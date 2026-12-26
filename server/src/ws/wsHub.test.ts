import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  createMatchService,
  type MatchRecord,
  type MatchRepository,
} from "../services/matchService.js";
import { type BallRecord, computeScorecard } from "../services/scorecardService.js";
import type { EmittedBallEvent } from "../services/simulatorService.js";
import { createWsHub, type WsBallEnvelope, type WsHub } from "./wsHub.js";

function makeMatch(id = "demo"): MatchRecord {
  const now = new Date().toISOString();
  return {
    id,
    title: "India vs Australia — Demo T20 Live",
    teamA: "IND",
    teamB: "AUS",
    status: "live",
    currentInnings: 1,
    currentOver: 0,
    currentBall: 0,
    totalOvers: 20,
    lastSeq: 0,
    metadata: {},
    updatedAt: now,
    createdAt: now,
  };
}

function makeBall(matchId: string, seq: number, runsBatter = 1, isLegal = true): BallRecord {
  return {
    id: seq,
    matchId,
    seq,
    innings: 1,
    overNumber: Math.floor((seq - 1) / 6),
    ballInOver: ((seq - 1) % 6) + 1,
    isLegal,
    runsBatter,
    runsExtras: isLegal ? 0 : 1,
    runsTotal: runsBatter + (isLegal ? 0 : 1),
    extraType: isLegal ? null : "wide",
    isWicket: false,
    wicketType: null,
    batter: "Rohit Sharma",
    nonStriker: "Yashasvi Jaiswal",
    bowler: "Mitchell Starc",
    commentary: null,
    emittedAt: new Date(Date.now() - 5000).toISOString(),
  };
}

function makeEvent(balls: BallRecord[], latest: BallRecord): EmittedBallEvent {
  return {
    matchId: latest.matchId,
    seq: latest.seq,
    emittedAt: Date.now(),
    ball: latest,
    scorecard: computeScorecard(balls),
    inningsEnded: false,
    cycleReset: false,
    previousCycleStartSeq: 0,
    completedOver: null,
  };
}

function createInMemoryMatchRepo(ballsStore: Map<string, BallRecord[]>, matches: Map<string, MatchRecord>): MatchRepository {
  return {
    async ensureDemoMatch() {
      if (!matches.has("demo")) matches.set("demo", makeMatch("demo"));
    },
    async listMatches() {
      return Array.from(matches.values());
    },
    async getMatchById(id) {
      return matches.get(id) ?? null;
    },
    async getBallsSince(id, sinceSeq) {
      return (ballsStore.get(id) ?? [])
        .filter((b) => b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq);
    },
    async getBallsForInnings(id, innings, afterSeq) {
      return (ballsStore.get(id) ?? [])
        .filter((b) => b.innings === innings && b.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq);
    },
  };
}

function openClient(url: string) {
  return new Promise<{
    ws: WebSocket;
    messages: Array<Record<string, unknown>>;
    ballFrames: WsBallEnvelope[];
    waitForBallCount: (count: number) => Promise<WsBallEnvelope[]>;
    waitForClose: () => Promise<number>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: Array<Record<string, unknown>> = [];
    const ballFrames: WsBallEnvelope[] = [];
    const waiters: Array<{ count: number; done: (frames: WsBallEnvelope[]) => void }> = [];
    let closedCode: number | null = null;
    const closeWaiters: Array<(code: number) => void> = [];

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      messages.push(parsed);
      if (parsed.type === "ball") {
        ballFrames.push(parsed as unknown as WsBallEnvelope);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (ballFrames.length >= waiters[i].count) {
            waiters[i].done([...ballFrames]);
            waiters.splice(i, 1);
          }
        }
      }
    });

    ws.on("close", (code) => {
      closedCode = code;
      while (closeWaiters.length) {
        closeWaiters.shift()!(code);
      }
    });

    ws.once("open", () => {
      resolve({
        ws,
        messages,
        ballFrames,
        waitForBallCount(count) {
          if (ballFrames.length >= count) return Promise.resolve([...ballFrames]);
          return new Promise((res) => waiters.push({ count, done: res }));
        },
        waitForClose() {
          if (closedCode !== null) return Promise.resolve(closedCode);
          return new Promise((res) => closeWaiters.push(res));
        },
      });
    });

    ws.once("error", reject);
  });
}

describe("wsHub", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()!();
    }
  });

  async function setupHub(options: {
    onBeforeCatchupQuery?: (matchId: string, since: number) => void | Promise<void>;
    onAfterBallsSince?: () => void;
    instanceId?: string;
    pubSub?: import("./wsHub.js").WsPubSubAdapter;
  } = {}) {
    const matches = new Map<string, MatchRecord>([["demo", makeMatch("demo")]]);
    const ballsStore = new Map<string, BallRecord[]>([["demo", []]]);
    const baseRepo = createInMemoryMatchRepo(ballsStore, matches);
    const wrappedRepo: MatchRepository = options.onAfterBallsSince
      ? {
          ...baseRepo,
          async getBallsSince(id, sinceSeq) {
            const rows = await baseRepo.getBallsSince(id, sinceSeq);
            options.onAfterBallsSince?.();
            return rows;
          },
        }
      : baseRepo;
    const matchService = createMatchService(wrappedRepo);
    const server: Server = http.createServer();
    const hub: WsHub = createWsHub({
      server,
      matchService,
      instanceId: options.instanceId,
      pubSub: options.pubSub,
      onBeforeCatchupQuery: options.onBeforeCatchupQuery,
    });
    await hub.pubSubReady;

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const baseWs = `ws://127.0.0.1:${port}/ws`;

    cleanups.push(async () => {
      await hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    return { ballsStore, matches, hub, baseWs };
  }

  it("replays DB rows then atomically drains buffered live balls with zero gaps or duplicates", async () => {
    let releaseQuery!: () => void;
    const queryGate = new Promise<void>((resolve) => {
      releaseQuery = resolve;
    });
    let catchupEntered!: () => void;
    const catchupStarted = new Promise<void>((resolve) => {
      catchupEntered = resolve;
    });

    let hubRef!: WsHub;
    let demoBallsRef!: BallRecord[];

    const { ballsStore, hub, baseWs } = await setupHub({
      onBeforeCatchupQuery: async () => {
        catchupEntered();
        await queryGate;
      },
      onAfterBallsSince: () => {
        // Ball 7 arrives strictly AFTER the DB snapshot was read, so it exists ONLY in the live buffer!
        const b7 = makeBall("demo", 7, 6);
        demoBallsRef.push(b7);
        hubRef.broadcastBall(makeEvent(demoBallsRef, b7));
      },
    });
    hubRef = hub;

    // Seed historical DB balls 1..5
    const demoBalls = ballsStore.get("demo")!;
    demoBallsRef = demoBalls;
    for (let s = 1; s <= 5; s++) {
      demoBalls.push(makeBall("demo", s, 2));
    }

    // Reconnect client requesting since=2 while DB catch-up is paused
    const client = await openClient(`${baseWs}?matchId=demo&since=2`);
    await catchupStarted;

    // Ball 6 is committed to DB AND broadcast while catch-up is paused (overlap -> must NOT duplicate).
    const b6 = makeBall("demo", 6, 4);
    demoBalls.push(b6);
    hub.broadcastBall(makeEvent(demoBalls, b6));

    // Now let DB catch-up query proceed (snapshot sees [3,4,5,6]; hook emits buffer-only ball 7).
    releaseQuery();
    const frames = await client.waitForBallCount(5);

    // Emit live ball 8 after promotion to live fan-out
    const b8 = makeBall("demo", 8, 1);
    demoBalls.push(b8);
    hub.broadcastBall(makeEvent(demoBalls, b8));

    const allFrames = await client.waitForBallCount(6);
    expect(allFrames.map((f) => f.seq)).toEqual([3, 4, 5, 6, 7, 8]);
    // Verify running scorecard accuracy across replay seeded from balls 1..2 (4 runs, 0.2 overs)
    expect(frames[0].scorecard).toMatchObject({ runs: 6, overs: "0.3", legalBalls: 3 });
    // Replayed DB rows (3..6) carry replayed: true and omit top-level numeric emittedAt
    expect(allFrames[0].replayed).toBe(true);
    expect(allFrames[0].emittedAt).toBeUndefined();
    expect(allFrames[3].replayed).toBe(true); // overlap ball 6 came from DB flush, deduped in buffer
    // Buffer-only live ball 7 and post-promotion live ball 8 carry numeric emittedAt
    expect(typeof allFrames[4].emittedAt).toBe("number");
    expect(allFrames[4].replayed).toBeUndefined();
    expect(typeof allFrames[5].emittedAt).toBe("number");
    expect(allFrames[5].replayed).toBeUndefined();

    client.ws.close();
  });

  it("pre-serializes each live broadcast once across 50 concurrent clients under 1s p99", async () => {
    const { ballsStore, hub, baseWs } = await setupHub();
    const demoBalls = ballsStore.get("demo")!;

    const clients = await Promise.all(
      Array.from({ length: 50 }, () => openClient(`${baseWs}?matchId=demo`)),
    );
    // Allow initial empty catch-up promotions to complete
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.getClientCount("demo")).toBe(50);

    const beforeSerialize = hub.getSerializeCount();
    const b1 = makeBall("demo", 1, 4);
    demoBalls.push(b1);
    const ev1 = makeEvent(demoBalls, b1);
    hub.broadcastBall(ev1);

    const receivedAll = await Promise.all(clients.map((c) => c.waitForBallCount(1)));
    expect(hub.getSerializeCount() - beforeSerialize).toBe(1);

    const latencies = receivedAll.map((frames) => {
      expect(frames[0].seq).toBe(1);
      expect(frames[0].type).toBe("ball");
      return Math.max(0, Date.now() - (frames[0].emittedAt ?? Date.now()));
    });
    latencies.sort((a, b) => a - b);
    const p99 = latencies[Math.floor(latencies.length * 0.99)];
    expect(p99).toBeLessThan(1000);

    for (const c of clients) c.ws.close();
  });

  it("rejects invalid since and unknown matchId with close code 1008", async () => {
    const { baseWs } = await setupHub();

    const badSince = await openClient(`${baseWs}?matchId=demo&since=-5`);
    expect(await badSince.waitForClose()).toBe(1008);
    expect(badSince.messages[0]).toMatchObject({ type: "error", code: "INVALID_SINCE" });

    const missingMatch = await openClient(`${baseWs}?matchId=does-not-exist`);
    expect(await missingMatch.waitForClose()).toBe(1008);
    expect(missingMatch.messages.some((m) => m.type === "error" && m.code === "MATCH_NOT_FOUND")).toBe(
      true,
    );
  });

  it("fans out all event types across two hubs via Pub/Sub even with same INSTANCE_ID and 0 clients on emitter", async () => {
    // Simple in-process Pub/Sub bus matching Redis semantics (echoes to all subscribers).
    const listeners = new Map<string, Set<(ch: string, msg: string) => void>>();
    const makeAdapter = () => ({
      pub: {
        async publish(channel: string, message: string) {
          const set = listeners.get(channel);
          if (!set) return 0;
          for (const fn of set) fn(channel, message);
          return set.size;
        },
      },
      sub: {
        async subscribe() {},
        async unsubscribe() {},
        on(_ev: "message", fn: (ch: string, msg: string) => void) {
          let set = listeners.get("krikbuzz:match:events");
          if (!set) {
            set = new Set();
            listeners.set("krikbuzz:match:events", set);
          }
          set.add(fn);
        },
        off(_ev: "message", fn: (ch: string, msg: string) => void) {
          listeners.get("krikbuzz:match:events")?.delete(fn);
        },
      },
    });

    // Both nodes intentionally share identical instanceId ("ws-node-1") as if spawned from the same .env!
    const nodeA = await setupHub({ instanceId: "ws-node-1", pubSub: makeAdapter() });
    const nodeB = await setupHub({ instanceId: "ws-node-1", pubSub: makeAdapter() });
    expect(nodeA.hub.originId).not.toBe(nodeB.hub.originId);

    // Connect client ONLY to Node B (Node A has 0 local clients!)
    const clientB = await openClient(`${nodeB.baseWs}?matchId=demo`);
    await new Promise((r) => setTimeout(r, 40));
    expect(nodeA.hub.getClientCount("demo")).toBe(0);
    expect(nodeB.hub.getClientCount("demo")).toBe(1);

    const b1 = makeBall("demo", 1, 6);
    nodeA.hub.broadcastBall(makeEvent([b1], b1));
    nodeA.hub.broadcastCommentary("demo", 1, "Massive six!");
    nodeA.hub.broadcastChat("demo", {
      id: 1,
      userId: "u1",
      user: "Aarav",
      text: "Boom!",
      createdAt: new Date().toISOString(),
    });
    nodeA.hub.broadcastLeaderboard("demo", [
      { rank: 1, userId: "u1", name: "Aarav", points: 10, scoredPredictions: 1, exactHits: 1 },
    ]);
    nodeA.hub.broadcastInningsSummary("demo", 1, ["H1", "H2", "H3"]);

    await new Promise((r) => setTimeout(r, 40));
    const types = clientB.messages.map((m) => m.type);
    expect(types).toContain("ball");
    expect(types).toContain("commentary");
    expect(types).toContain("chat");
    expect(types).toContain("leaderboard");
    expect(types).toContain("innings_summary");
    // No duplicate ball delivery on Node B
    expect(clientB.ballFrames.map((f) => f.seq)).toEqual([1]);

    clientB.ws.close();
  });
});
