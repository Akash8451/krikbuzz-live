import { randomUUID } from "node:crypto";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp } from "../app.js";
import {
  AuthError,
  createAuthService,
  type CreateUserInput,
  type UserRecord,
  type UserRepository,
} from "../services/authService.js";
import { createChatService } from "../services/chatService.js";
import { createInningsSummaryService } from "../services/inningsSummaryService.js";
import { createLlmService } from "../services/llmService.js";
import {
  createMatchService,
  MatchError,
  type MatchRecord,
  type MatchRepository,
} from "../services/matchService.js";
import { createAskMatchService } from "../services/matchStatsService.js";
import { createInMemoryRateLimiter } from "../services/rateLimiter.js";
import {
  createPredictionService,
  type LeaderboardEntry,
  type PredictionRecord,
  type PredictionStore,
  type PredictionTx,
  scoreCompletedOverInTx,
} from "../services/predictionService.js";
import type { BallRecord } from "../services/scorecardService.js";
import {
  createSimulatorService,
  type SimulatorStore,
  type SimulatorTx,
} from "../services/simulatorService.js";
import { createWsHub, type WsHub } from "../ws/wsHub.js";

const TEST_SECRET = "predictions-route-test-jwt-secret-123";
const ADMIN_EMAIL = "admin@krikbuzz.live";
const ADMIN_PASSWORD = "AdminPassword123!";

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
    metadata: {},
    updatedAt: now,
    createdAt: now,
  };
}

describe("M4 Predictions, Locking, Scoring & Leaderboard routes + WS push", () => {
  const users = new Map<string, UserRecord>();
  const matches = new Map<string, MatchRecord>();
  const balls = new Map<string, BallRecord[]>();
  const predictions: PredictionRecord[] = [];
  let nextBallId = 1;
  let nextPredId = 1;
  let txChain = Promise.resolve();

  const userRepo: UserRepository = {
    async findByEmail(email) {
      for (const u of users.values()) if (u.email === email) return u;
      return null;
    },
    async createUser(input: CreateUserInput) {
      for (const u of users.values()) {
        if (u.email === input.email) {
          throw new AuthError(409, "EMAIL_TAKEN", "Email already taken");
        }
      }
      const record: UserRecord = {
        id: randomUUID(),
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: input.role,
        createdAt: new Date(),
      };
      users.set(record.id, record);
      return record;
    },
  };

  const buildPredTx = (): PredictionTx => ({
    async lockMatch(matchId) {
      const m = matches.get(matchId);
      return m ? structuredClone(m) : null;
    },
    async hasBallInOver(matchId, innings, overNumber, afterSeq) {
      return (balls.get(matchId) ?? []).some(
        (b) => b.innings === innings && b.overNumber === overNumber && b.seq > afterSeq,
      );
    },
    async insertPrediction(input) {
      const dup = predictions.find(
        (p) =>
          p.matchId === input.matchId &&
          p.userId === input.userId &&
          p.innings === input.innings &&
          p.over === input.over,
      );
      if (dup) {
        throw new MatchError(409, "DUPLICATE_PREDICTION", "Duplicate prediction");
      }
      const row: PredictionRecord = {
        id: nextPredId++,
        matchId: input.matchId,
        userId: input.userId,
        innings: input.innings,
        over: input.over,
        bucket: input.bucket,
        actualRuns: null,
        pointsAwarded: null,
        scoredAt: null,
        createdAt: new Date().toISOString(),
      };
      predictions.push(row);
      return structuredClone(row);
    },
    async getUnscoredPredictionsForOver(matchId, innings, overNumber) {
      return predictions
        .filter(
          (p) =>
            p.matchId === matchId &&
            p.innings === innings &&
            p.over === overNumber &&
            p.scoredAt === null,
        )
        .map((p) => ({ id: p.id, bucket: p.bucket }));
    },
    async markPredictionScored({ id, actualRuns, pointsAwarded }) {
      const found = predictions.find((p) => p.id === id && p.scoredAt === null);
      if (!found) return false;
      found.actualRuns = actualRuns;
      found.pointsAwarded = pointsAwarded;
      found.scoredAt = new Date().toISOString();
      return true;
    },
    async getLeaderboard(matchId) {
      const totals = new Map<
        string,
        { userId: string; name: string; points: number; scoredPredictions: number; exactHits: number }
      >();
      for (const p of predictions) {
        if (p.matchId !== matchId || p.pointsAwarded === null) continue;
        const curr = totals.get(p.userId) ?? {
          userId: p.userId,
          name: users.get(p.userId)?.name ?? p.userId,
          points: 0,
          scoredPredictions: 0,
          exactHits: 0,
        };
        curr.points += p.pointsAwarded;
        curr.scoredPredictions += 1;
        if (p.pointsAwarded === 10) curr.exactHits += 1;
        totals.set(p.userId, curr);
      }
      return Array.from(totals.values())
        .sort(
          (a, b) =>
            b.points - a.points ||
            b.exactHits - a.exactHits ||
            a.name.localeCompare(b.name) ||
            a.userId.localeCompare(b.userId),
        )
        .map((e, idx) => ({ rank: idx + 1, ...e }));
    },
    async deletePredictionsForMatch(matchId) {
      const before = predictions.length;
      for (let i = predictions.length - 1; i >= 0; i--) {
        if (predictions[i].matchId === matchId) predictions.splice(i, 1);
      }
      return before - predictions.length;
    },
  });

  const withLock = async <T>(work: () => Promise<T>): Promise<T> => {
    const run = txChain.then(work);
    txChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const predictionStore: PredictionStore = {
    withTransaction: (work) => withLock(() => work(buildPredTx())),
    async getMatchById(matchId) {
      return matches.get(matchId) ?? null;
    },
    async getLeaderboard(matchId) {
      return buildPredTx().getLeaderboard(matchId);
    },
  };

  const simStore: SimulatorStore = (work) =>
    withLock(() => {
      const tx: SimulatorTx = {
        async lockMatch(matchId) {
          const m = matches.get(matchId);
          return m ? structuredClone(m) : null;
        },
        async getBallsForInnings(matchId, innings, afterSeq) {
          return (balls.get(matchId) ?? [])
            .filter((b) => b.innings === innings && b.seq > afterSeq)
            .sort((a, b) => a.seq - b.seq);
        },
        async insertBall(ball) {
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
        async updateMatchState(update) {
          const current = matches.get(update.matchId);
          if (!current) return;
          matches.set(update.matchId, {
            ...current,
            currentInnings: update.currentInnings,
            currentOver: update.currentOver,
            currentBall: update.currentBall,
            lastSeq: update.lastSeq,
            metadata: structuredClone(update.metadata),
            updatedAt: new Date().toISOString(),
          });
        },
        async onOverCompleted(info) {
          const res = await scoreCompletedOverInTx(buildPredTx(), info);
          return { scoredCount: res.scoredCount, leaderboard: res.leaderboard };
        },
      };
      return work(tx);
    });

  const matchRepo: MatchRepository = {
    async ensureDemoMatch() {
      if (!matches.has("demo")) matches.set("demo", makeDemoMatch());
    },
    async listMatches() {
      return Array.from(matches.values());
    },
    async getMatchById(id) {
      return matches.get(id) ?? null;
    },
    async getBallsSince(id, sinceSeq) {
      return (balls.get(id) ?? []).filter((b) => b.seq > sinceSeq);
    },
    async getBallsForInnings(id, innings, afterSeq) {
      return (balls.get(id) ?? []).filter((b) => b.innings === innings && b.seq > afterSeq);
    },
  };

  const authService = createAuthService({
    repo: userRepo,
    jwtSecret: TEST_SECRET,
    bcryptRounds: 4,
  });
  const matchService = createMatchService(matchRepo);
  const predictionService = createPredictionService(predictionStore);
  let wsHub!: WsHub;
  const simulatorService = createSimulatorService({
    store: simStore,
    onBallEmitted: (event) => wsHub?.broadcastBall(event),
    onLeaderboardUpdated: (matchId, leaderboard) => wsHub?.broadcastLeaderboard(matchId, leaderboard),
  });

  let server: Server;
  let baseUrl: string;
  let wsUrl: string;
  let adminToken: string;
  let fan1Token: string;
  let fan2Token: string;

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
    await authService.ensureAdminUser({
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      name: "Match Admin",
    });
    adminToken = (await authService.login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).token;
    fan1Token = (
      await authService.signup({
        email: "aarav@krikbuzz.test",
        password: "Password123!",
        name: "Aarav",
      })
    ).token;
    fan2Token = (
      await authService.signup({
        email: "diya@krikbuzz.test",
        password: "Password123!",
        name: "Diya",
      })
    ).token;

    const chatService = createChatService({
      repo: {
        getMatchById: async () => null,
        insertMessage: async () => {
          throw new Error("Unused in predictions.test.ts");
        },
        getLatestMessages: async () => [],
      },
      rateLimiter: createInMemoryRateLimiter({ limit: 5, windowMs: 10_000 }),
      llmService: createLlmService(),
    });
    const askMatchService = createAskMatchService({
      repo: { getMatchById: async () => null, getBallsAfterSeq: async () => [] },
      llmService: createLlmService(),
    });
    const inningsSummaryService = createInningsSummaryService({
      summaryRepo: { upsertSummary: async () => { throw new Error("Unused"); }, getSummaries: async () => [] },
      statsRepo: { getMatchById: async () => null, getBallsAfterSeq: async () => [] },
      llmService: createLlmService(),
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
    predictions.length = 0;
    matches.set("demo", makeDemoMatch());
  });

  afterAll(async () => {
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("validates auth, payload, and unknown match on predictions and leaderboard", async () => {
    expect(
      (
        await req("/api/matches/demo/predictions", {
          method: "POST",
          body: { innings: 1, over: 0, bucket: "0-5" },
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await req("/api/matches/demo/predictions", {
          method: "POST",
          token: fan1Token,
          body: { innings: 3, over: 0, bucket: "0-5" },
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await req("/api/matches/demo/predictions", {
          method: "POST",
          token: fan1Token,
          body: { innings: 1, over: 20, bucket: "6-10" },
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await req("/api/matches/missing/predictions", {
          method: "POST",
          token: fan1Token,
          body: { innings: 1, over: 0, bucket: "6-10" },
        })
      ).status,
    ).toBe(404);

    expect((await req("/api/matches/missing/leaderboard")).status).toBe(404);
  });

  it("rejects concurrent duplicates and late predictions (including after wide ball 1) with 409", async () => {
    // Concurrent duplicate for over 1 -> one 201, one 409
    const [p1, p2] = await Promise.all([
      req("/api/matches/demo/predictions", {
        method: "POST",
        token: fan1Token,
        body: { innings: 1, over: 1, bucket: "0-5" },
      }),
      req("/api/matches/demo/predictions", {
        method: "POST",
        token: fan1Token,
        body: { innings: 1, over: 1, bucket: "11+" },
      }),
    ]);
    expect([p1.status, p2.status].sort()).toEqual([201, 409]);

    // Bowl a wide as the very first delivery of over 0 (currentBall stays 0, yet over 0 has started!)
    const wide = await req("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
      body: { extraType: "wide" },
    });
    expect(wide.status).toBe(200);

    const late = await req("/api/matches/demo/predictions", {
      method: "POST",
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: "6-10" },
    });
    expect(late.status).toBe(409);
  });

  it("scores over on 6th legal delivery, updates GET /leaderboard, and broadcasts WS leaderboard frame", async () => {
    // Aarav predicts 11+ (exact), Diya predicts 6-10 (adjacent) for over 0
    expect(
      (
        await req("/api/matches/demo/predictions", {
          method: "POST",
          token: fan1Token,
          body: { innings: 1, over: 0, bucket: "11+" },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req("/api/matches/demo/predictions", {
          method: "POST",
          token: fan2Token,
          body: { innings: 1, over: 0, bucket: "6-10" },
        })
      ).status,
    ).toBe(201);

    const ws = new WebSocket(wsUrl);
    const lbFramePromise = new Promise<{
      type: string;
      matchId: string;
      leaderboard: LeaderboardEntry[];
    }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for leaderboard WS frame")), 3000);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; matchId: string; leaderboard: LeaderboardEntry[] };
        if (msg.type === "leaderboard") {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    // Wait briefly for catch-up promotion to live phase
    await new Promise((r) => setTimeout(r, 40));

    // Bowl 6 legal deliveries totaling 12 runs (bucket "11+")
    for (let i = 0; i < 6; i++) {
      const res = await req("/api/matches/demo/simulate", {
        method: "POST",
        token: adminToken,
        body: { runsBatter: 2 },
      });
      expect(res.status).toBe(200);
    }

    const wsLb = await lbFramePromise;
    expect(wsLb.type).toBe("leaderboard");
    expect(wsLb.matchId).toBe("demo");
    expect(wsLb.leaderboard.map((e) => [e.rank, e.name, e.points])).toEqual([
      [1, "Aarav", 10],
      [2, "Diya", 3],
    ]);

    const restLb = await req("/api/matches/demo/leaderboard");
    expect(restLb.status).toBe(200);
    expect(restLb.data?.leaderboard).toEqual(wsLb.leaderboard);

    ws.close();
  });

  it("scores mid-over target chase on cycleReset and allows fresh predictions in next cycle", async () => {
    matches.set("demo", {
      ...makeDemoMatch(),
      currentInnings: 2,
      totalOvers: 1,
      metadata: { target: 10, cycle: 1, cycleStartSeq: 0 },
    });

    // Predict innings 2, over 0 -> 11+ (target 10 chased via 6 + 6 = 12 mid-over!)
    expect(
      (
        await req("/api/matches/demo/predictions", {
          method: "POST",
          token: fan1Token,
          body: { innings: 2, over: 0, bucket: "11+" },
        })
      ).status,
    ).toBe(201);

    const ws = new WebSocket(wsUrl);
    const lbFramePromise = new Promise<{ leaderboard: LeaderboardEntry[] }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for cycleReset leaderboard")), 3000);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; leaderboard: LeaderboardEntry[] };
        if (msg.type === "leaderboard") {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    await req("/api/matches/demo/simulate", { method: "POST", token: adminToken, body: { runsBatter: 6 } });
    const win = await req("/api/matches/demo/simulate", { method: "POST", token: adminToken, body: { runsBatter: 6 } });
    expect(win.status).toBe(200);
    expect(win.data?.inningsEnded).toBe(true);
    expect(win.data?.cycleReset).toBe(true);

    const wsLb = await lbFramePromise;
    expect(wsLb.leaderboard).toEqual([
      expect.objectContaining({ rank: 1, name: "Aarav", points: 10, exactHits: 1 }),
    ]);

    // Next cycle allows fresh predictions on both (1, 0) and (2, 0) without old-cycle UNIQUE conflict!
    const nextCyclePred = await req("/api/matches/demo/predictions", {
      method: "POST",
      token: fan1Token,
      body: { innings: 1, over: 0, bucket: "0-5" },
    });
    expect(nextCyclePred.status).toBe(201);
    const sameKeyNextCycle = await req("/api/matches/demo/predictions", {
      method: "POST",
      token: fan1Token,
      body: { innings: 2, over: 0, bucket: "6-10" },
    });
    expect(sameKeyNextCycle.status).toBe(201);

    ws.close();
  });
});
