import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp } from "../app.js";
import { createAuthService } from "../services/authService.js";
import { createChatService } from "../services/chatService.js";
import { createCommentaryService } from "../services/commentaryService.js";
import {
  createInningsSummaryService,
  type InningsSummaryRecord,
} from "../services/inningsSummaryService.js";
import { createLlmService } from "../services/llmService.js";
import {
  createMatchService,
  type MatchRecord,
  type MatchRepository,
} from "../services/matchService.js";
import { createAskMatchService, REFUSAL_ANSWER } from "../services/matchStatsService.js";
import { createPredictionService } from "../services/predictionService.js";
import { createInMemoryRateLimiter } from "../services/rateLimiter.js";
import type { BallRecord } from "../services/scorecardService.js";
import {
  createSimulatorService,
  type SimulatorStore,
  type SimulatorTx,
} from "../services/simulatorService.js";
import { createWsHub, type WsHub } from "../ws/wsHub.js";

const TEST_SECRET = "ask-route-test-jwt-secret-123456";

function makeDemoMatch(): MatchRecord {
  const now = new Date().toISOString();
  return {
    id: "demo",
    title: "India vs Australia — Demo T20 Live",
    teamA: "IND",
    teamB: "AUS",
    status: "live",
    currentInnings: 1,
    currentOver: 0,
    currentBall: 0,
    totalOvers: 20,
    lastSeq: 0,
    metadata: { cycle: 1, cycleStartSeq: 0 },
    updatedAt: now,
    createdAt: now,
  };
}

describe("M6 Async Commentary Patch & Grounded POST /api/matches/:id/ask", () => {
  const matches = new Map<string, MatchRecord>();
  const balls = new Map<string, BallRecord[]>();
  let nextBallId = 1;
  let adminToken: string;
  let wsHub!: WsHub;
  let server: Server;
  let baseUrl: string;
  let wsUrl: string;

  async function req(
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, data };
  }

  beforeAll(async () => {
    const userStore = new Map<string, { id: string; email: string; passwordHash: string; name: string; role: "fan" | "admin" }>();
    const authService = createAuthService({
      repo: {
        findByEmail: async (e) => userStore.get(e) ?? null,
        createUser: async (input) => {
          const rec = { id: "admin-id", ...input };
          userStore.set(input.email, rec);
          return rec;
        },
      },
      jwtSecret: TEST_SECRET,
      bcryptRounds: 4,
    });
    await authService.ensureAdminUser({
      email: "admin@krikbuzz.live",
      password: "AdminPassword123!",
      name: "Admin",
    });
    adminToken = (
      await authService.login({ email: "admin@krikbuzz.live", password: "AdminPassword123!" })
    ).token;

    const matchRepo: MatchRepository = {
      async ensureDemoMatch() {},
      async listMatches() {
        return Array.from(matches.values());
      },
      async getMatchById(id) {
        return matches.get(id) ?? null;
      },
      async getBallsSince(id, sinceSeq) {
        return (balls.get(id) ?? []).filter((b) => b.seq > sinceSeq).sort((a, b) => a.seq - b.seq);
      },
      async getBallsForInnings(id, innings, afterSeq) {
        return (balls.get(id) ?? [])
          .filter((b) => b.innings === innings && b.seq > afterSeq)
          .sort((a, b) => a.seq - b.seq);
      },
    };
    const matchService = createMatchService(matchRepo);
    const llmService = createLlmService(); // unconfigured -> deterministic grounded fallback

    const commentaryService = createCommentaryService({
      repo: {
        saveCommentary: async (matchId, seq, text) => {
          const row = (balls.get(matchId) ?? []).find((b) => b.seq === seq);
          if (row) row.commentary = text;
        },
      },
      llmService,
      onCommentaryReady: (matchId, seq, text) => wsHub?.broadcastCommentary(matchId, seq, text),
    });

    const askMatchService = createAskMatchService({
      repo: {
        getMatchById: async (id) => matches.get(id) ?? null,
        getBallsAfterSeq: async (id, afterSeq) =>
          (balls.get(id) ?? []).filter((b) => b.seq > afterSeq).sort((a, b) => a.seq - b.seq),
      },
      llmService,
    });

    const simStore: SimulatorStore = async (work) => {
      const tx: SimulatorTx = {
        lockMatch: async (id) => {
          const m = matches.get(id);
          return m ? structuredClone(m) : null;
        },
        getBallsForInnings: async (id, innings, afterSeq) =>
          (balls.get(id) ?? []).filter((b) => b.innings === innings && b.seq > afterSeq),
        insertBall: async (ball) => {
          const saved: BallRecord = {
            id: nextBallId++,
            ...ball,
            runsTotal: ball.runsBatter + ball.runsExtras,
            commentary: null,
            emittedAt: new Date().toISOString(),
          };
          const list = balls.get(ball.matchId) ?? [];
          list.push(saved);
          balls.set(ball.matchId, list);
          return saved;
        },
        updateMatchState: async (update) => {
          const curr = matches.get(update.matchId);
          if (curr) {
            matches.set(update.matchId, {
              ...curr,
              currentInnings: update.currentInnings,
              currentOver: update.currentOver,
              currentBall: update.currentBall,
              lastSeq: update.lastSeq,
              metadata: structuredClone(update.metadata),
              updatedAt: new Date().toISOString(),
            });
          }
        },
      };
      return work(tx);
    };

    const summaries = new Map<string, InningsSummaryRecord>();
    const inningsSummaryService = createInningsSummaryService({
      summaryRepo: {
        upsertSummary: async (input) => {
          const rec: InningsSummaryRecord = {
            id: summaries.size + 1,
            ...input,
            createdAt: new Date().toISOString(),
          };
          summaries.set(`${input.matchId}:${input.innings}`, rec);
          return rec;
        },
        getSummaries: async (matchId) =>
          Array.from(summaries.values())
            .filter((s) => s.matchId === matchId)
            .sort((a, b) => a.innings - b.innings),
      },
      statsRepo: {
        getMatchById: async (id) => matches.get(id) ?? null,
        getBallsAfterSeq: async (id, afterSeq) =>
          (balls.get(id) ?? []).filter((b) => b.seq > afterSeq).sort((a, b) => a.seq - b.seq),
      },
      llmService,
      onSummaryReady: (matchId, innings, highlights) =>
        wsHub?.broadcastInningsSummary(matchId, innings, highlights),
    });

    const simulatorService = createSimulatorService({
      store: simStore,
      onBallEmitted: (event) => {
        wsHub?.broadcastBall(event);
        commentaryService.scheduleForBall(event);
        inningsSummaryService.scheduleForBall(event);
      },
    });

    const predictionService = createPredictionService({
      withTransaction: () => {
        throw new Error("Unused");
      },
      getMatchById: async () => null,
      getLeaderboard: async () => [],
    });
    const chatService = createChatService({
      repo: {
        getMatchById: async () => null,
        insertMessage: async () => {
          throw new Error("Unused");
        },
        getLatestMessages: async () => [],
      },
      rateLimiter: createInMemoryRateLimiter({ limit: 5, windowMs: 10_000 }),
      llmService,
    });

    const app = createApp({
      authService,
      matchService,
      simulatorService,
      predictionService,
      chatService,
      askMatchService,
      inningsSummaryService,
      jwtSecret: TEST_SECRET,
    });
    server = http.createServer(app);
    wsHub = createWsHub({ server, matchService });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws?matchId=demo`;
  });

  beforeEach(() => {
    matches.clear();
    balls.clear();
    nextBallId = 1;
    matches.set("demo", makeDemoMatch());
  });

  afterAll(async () => {
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("emits ball immediately followed by async commentary WS patch and persists balls.commentary", async () => {
    const ws = new WebSocket(wsUrl);
    const seenTypes: Array<{ type: string; seq?: number; text?: string }> = [];
    const done = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Timed out waiting for ball + commentary")), 3000);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; seq?: number; text?: string };
        if (msg.type === "ball" || msg.type === "commentary") {
          seenTypes.push(msg);
          if (seenTypes.some((m) => m.type === "ball") && seenTypes.some((m) => m.type === "commentary")) {
            clearTimeout(t);
            resolve();
          }
        }
      });
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    const sim = await req("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
      body: { runsBatter: 4 },
    });
    expect(sim.status).toBe(200);
    await done;

    // Ball event MUST arrive before commentary patch
    expect(seenTypes[0].type).toBe("ball");
    expect(seenTypes[1]).toMatchObject({ type: "commentary", seq: 1 });
    expect(typeof seenTypes[1].text).toBe("string");
    expect(seenTypes[1].text!.length).toBeGreaterThan(0);
    expect(balls.get("demo")![0].commentary).toBe(seenTypes[1].text);
    ws.close();
  });

  it("answers grounded match stats publicly and refuses invalid, unknown, and unanswerable questions", async () => {
    expect((await req("/api/matches/demo/ask", { method: "POST", body: { question: "   " } })).status).toBe(400);
    for (const bad of [
      '{"q":"score"}',
      "[1,2,3]",
      "<script>alert(1)</script>",
      "SELECT * FROM matches",
      "DROP TABLE balls",
      "javascript:alert(1)",
    ]) {
      const rejected = await req("/api/matches/demo/ask", { method: "POST", body: { question: bad } });
      expect(rejected.status).toBe(400);
      expect(rejected.data?.error).toBe("Please ask a plain-text question about the match.");
    }
    expect((await req("/api/matches/demo/ask", { method: "POST", body: { question: "a".repeat(241) } })).status).toBe(400);
    expect((await req("/api/matches/missing/ask", { method: "POST", body: { question: "Who is top scorer?" } })).status).toBe(404);

    // Emit 2 deliveries: Rohit hits 6, then Starc bowls Rohit out
    await req("/api/matches/demo/simulate", { method: "POST", token: adminToken, body: { runsBatter: 6 } });
    await req("/api/matches/demo/simulate", { method: "POST", token: adminToken, body: { isWicket: true, wicketType: "caught" } });

    const topScorer = await req("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "Top scorer so far?" },
    });
    expect(topScorer.status).toBe(200);
    expect(String(topScorer.data?.answer)).toContain("Rohit Sharma");
    expect(String(topScorer.data?.answer)).toContain("6 runs");

    const bestBowling = await req("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "Best bowling figures?" },
    });
    expect(bestBowling.status).toBe(200);
    expect(String(bestBowling.data?.answer)).toContain("Mitchell Starc");
    expect(String(bestBowling.data?.answer)).toContain("1 wickets");

    const wicketSummary = await req("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "Summary of wickets" },
    });
    expect(wicketSummary.status).toBe(200);
    expect(String(wicketSummary.data?.answer)).toContain("Rohit Sharma");
    expect(String(wicketSummary.data?.answer)).toContain("caught");

    const topBowler = await req("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "Who took the most wickets?" },
    });
    expect(topBowler.status).toBe(200);
    expect(String(topBowler.data?.answer)).toContain("Mitchell Starc");
    expect(String(topBowler.data?.answer)).toContain("1 wickets");

    const score = await req("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "What is the current score?" },
    });
    expect(score.status).toBe(200);
    expect(String(score.data?.answer)).toContain("IND 6/1 in 0.2 overs");

    const refused = await req("/api/matches/demo/ask", {
      method: "POST",
      body: { question: "What was the ball speed and pitch report?" },
    });
    expect(refused.status).toBe(200);
    expect(refused.data?.answer).toBe(REFUSAL_ANSWER);
  });

  it("emits grounded innings_summary WS event on innings end and exposes GET /summaries", async () => {
    matches.set("demo", { ...makeDemoMatch(), totalOvers: 1 });
    const ws = new WebSocket(wsUrl);
    const summaryPromise = new Promise<{
      type: string;
      matchId: string;
      innings: number;
      highlights: string[];
    }>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("Timed out waiting for innings_summary")), 3000);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          matchId: string;
          innings: number;
          highlights: string[];
        };
        if (msg.type === "innings_summary") {
          clearTimeout(t);
          resolve(msg);
        }
      });
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    for (let i = 0; i < 6; i++) {
      const res = await req("/api/matches/demo/simulate", {
        method: "POST",
        token: adminToken,
        body: { runsBatter: 2 },
      });
      expect(res.status).toBe(200);
    }

    const summaryMsg = await summaryPromise;
    expect(summaryMsg.type).toBe("innings_summary");
    expect(summaryMsg.matchId).toBe("demo");
    expect(summaryMsg.innings).toBe(1);
    expect(summaryMsg.highlights).toHaveLength(3);
    expect(summaryMsg.highlights[0]).toContain("IND finished innings 1 at 12/0 in 1.0 overs");

    const getSummaries = await req("/api/matches/demo/summaries");
    expect(getSummaries.status).toBe(200);
    expect(getSummaries.data?.summaries).toHaveLength(1);
    expect((getSummaries.data?.summaries as Array<{ highlights: string[] }>)[0].highlights).toEqual(
      summaryMsg.highlights,
    );
    expect((await req("/api/matches/missing/summaries")).status).toBe(404);
    ws.close();
  });
});
