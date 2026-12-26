import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  type MatchRecord,
  type MatchRepository,
} from "../services/matchService.js";
import { createAskMatchService } from "../services/matchStatsService.js";
import { createPredictionService } from "../services/predictionService.js";
import { createInMemoryRateLimiter } from "../services/rateLimiter.js";
import {
  createSimulatorService,
  type SimulatorStore,
  type SimulatorTx,
} from "../services/simulatorService.js";
import type { BallRecord } from "../services/scorecardService.js";

function createInMemoryMatchStore(initialMatches: MatchRecord[]) {
  const matches = new Map<string, MatchRecord>(initialMatches.map((m) => [m.id, structuredClone(m)]));
  const balls = new Map<string, BallRecord[]>();
  let nextId = 1;
  const store: SimulatorStore = async <T>(work: (tx: SimulatorTx) => Promise<T>) => {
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
          id: nextId++,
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
    };
    return work(tx);
  };
  return { matches, balls, store };
}

const TEST_SECRET = "matches-route-test-jwt-secret-12345";
const ADMIN_EMAIL = "admin@krikbuzz.live";
const ADMIN_PASSWORD = "AdminPassword123!";

function createInMemoryUserRepo(): UserRepository {
  const rows = new Map<string, UserRecord>();
  return {
    async findByEmail(email) {
      return rows.get(email) ?? null;
    },
    async createUser(input: CreateUserInput) {
      if (rows.has(input.email)) {
        throw new AuthError(409, "EMAIL_TAKEN", "Email already taken");
      }
      const record: UserRecord = {
        id: randomUUID(),
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: input.role,
        createdAt: new Date(),
      };
      rows.set(input.email, record);
      return record;
    },
  };
}

function createDemoMatch(): MatchRecord {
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

describe("M2 Matches, Balls Replay, and Simulate HTTP routes", () => {
  const mem = createInMemoryMatchStore([createDemoMatch()]);
  const matchRepo: MatchRepository = {
    async ensureDemoMatch() {
      if (!mem.matches.has("demo")) mem.matches.set("demo", createDemoMatch());
    },
    async listMatches() {
      return Array.from(mem.matches.values());
    },
    async getMatchById(matchId) {
      return mem.matches.get(matchId) ?? null;
    },
    async getBallsSince(matchId, sinceSeq) {
      return (mem.balls.get(matchId) ?? [])
        .filter((b) => b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq);
    },
    async getBallsForInnings(matchId, innings, afterSeq) {
      return (mem.balls.get(matchId) ?? [])
        .filter((b) => b.innings === innings && b.seq > afterSeq)
        .sort((a, b) => a.seq - b.seq);
    },
  };

  const authService = createAuthService({
    repo: createInMemoryUserRepo(),
    jwtSecret: TEST_SECRET,
    bcryptRounds: 4,
  });
  const matchService = createMatchService(matchRepo);
  const predictionService = createPredictionService({
    withTransaction: () => {
      throw new Error("Unused in matches.test.ts");
    },
    getMatchById: async () => null,
    getLeaderboard: async () => [],
  });
  const simulatorService = createSimulatorService({ store: mem.store });

  let server: Server;
  let baseUrl: string;
  let adminToken: string;
  let fanToken: string;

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
    const adminLogin = await authService.login({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    adminToken = adminLogin.token;

    const fanSignup = await authService.signup({
      email: "fan@krikbuzz.test",
      password: "FanPassword123!",
      name: "Test Fan",
    });
    fanToken = fanSignup.token;

    const chatService = createChatService({
      repo: {
        getMatchById: async () => null,
        insertMessage: async () => {
          throw new Error("Unused in matches.test.ts");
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
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    mem.matches.clear();
    mem.balls.clear();
    mem.matches.set("demo", createDemoMatch());
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("GET /api/matches returns demo match with initial scorecard publicly", async () => {
    const res = await req("/api/matches");
    expect(res.status).toBe(200);
    const matches = res.data?.matches as Array<Record<string, unknown>>;
    expect(Array.isArray(matches)).toBe(true);
    expect(matches.some((m) => m.id === "demo")).toBe(true);
    expect(matches[0].scorecard).toEqual({
      runs: 0,
      wickets: 0,
      overs: "0.0",
      runRate: 0,
      legalBalls: 0,
      extras: 0,
    });
  });

  it("emits balls via admin /simulate, preserves wide/noball math, and replays strictly ordered by seq > since", async () => {
    // Emit wide (seq 1, illegal)
    const s1 = await req("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
      body: { extraType: "wide" },
    });
    expect(s1.status).toBe(200);
    expect(s1.data?.seq).toBe(1);
    expect(s1.data?.scorecard).toMatchObject({ runs: 1, overs: "0.0", legalBalls: 0, extras: 1 });

    // Emit noball + 6 (seq 2, illegal)
    const s2 = await req("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
      body: { extraType: "noball", runsBatter: 6 },
    });
    expect(s2.status).toBe(200);
    expect(s2.data?.seq).toBe(2);
    expect(s2.data?.scorecard).toMatchObject({ runs: 8, overs: "0.0", legalBalls: 0, extras: 2 });

    // Emit legal 4 (seq 3, legal -> 0.1)
    const s3 = await req("/api/matches/demo/simulate", {
      method: "POST",
      token: adminToken,
      body: { runsBatter: 4 },
    });
    expect(s3.status).toBe(200);
    expect(s3.data?.seq).toBe(3);
    expect(s3.data?.scorecard).toMatchObject({ runs: 12, overs: "0.1", legalBalls: 1, runRate: 72 });

    // Replay all balls (default since=0)
    const allBalls = await req("/api/matches/demo/balls");
    expect(allBalls.status).toBe(200);
    expect((allBalls.data?.balls as Array<{ seq: number }>).map((b) => b.seq)).toEqual([1, 2, 3]);

    // Replay strictly since=1 -> [2, 3]
    const since1 = await req("/api/matches/demo/balls?since=1");
    expect(since1.status).toBe(200);
    expect((since1.data?.balls as Array<{ seq: number }>).map((b) => b.seq)).toEqual([2, 3]);

    // GET /api/matches reflects live scorecard
    const matchesRes = await req("/api/matches");
    const demo = (matchesRes.data?.matches as Array<Record<string, unknown>>).find(
      (m) => m.id === "demo",
    );
    expect(demo?.lastSeq).toBe(3);
    expect(demo?.scorecard).toMatchObject({ runs: 12, overs: "0.1", legalBalls: 1, extras: 2 });
  });

  it("validates since parameter, unknown matches, and invalid ball overrides", async () => {
    expect((await req("/api/matches/demo/balls?since=-1")).status).toBe(400);
    expect((await req("/api/matches/demo/balls?since=abc")).status).toBe(400);
    expect((await req("/api/matches/unknown-match/balls")).status).toBe(404);
    expect(
      (
        await req("/api/matches/unknown-match/simulate", {
          method: "POST",
          token: adminToken,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await req("/api/matches/demo/simulate", {
          method: "POST",
          token: adminToken,
          body: { extraType: "wide", runsBatter: 2 },
        })
      ).status,
    ).toBe(400);
    // RBAC still enforced
    expect((await req("/api/matches/demo/simulate", { method: "POST" })).status).toBe(401);
    expect(
      (await req("/api/matches/demo/simulate", { method: "POST", token: fanToken })).status,
    ).toBe(403);
  });
});
