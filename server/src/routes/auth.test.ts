import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import {
  AuthError,
  createAuthService,
  type CreateUserInput,
  signAuthToken,
  type UserRecord,
  type UserRepository,
} from "../services/authService.js";
import { createChatService } from "../services/chatService.js";
import { createInningsSummaryService } from "../services/inningsSummaryService.js";
import { createLlmService } from "../services/llmService.js";
import { createMatchService, type MatchRecord, type MatchRepository } from "../services/matchService.js";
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

const TEST_SECRET = "integration-test-jwt-secret-12345";
const ADMIN_EMAIL = "admin@krikbuzz.live";
const ADMIN_PASSWORD = "AdminPassword123!";

function createInMemoryUserRepo(): UserRepository & { clear(): void } {
  const rows = new Map<string, UserRecord>();
  return {
    clear() {
      rows.clear();
    },
    async findByEmail(email: string) {
      return rows.get(email) ?? null;
    },
    async createUser(input: CreateUserInput) {
      if (rows.has(input.email)) {
        throw new AuthError(409, "EMAIL_TAKEN", "An account with this email already exists");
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

describe("M1 Auth & RBAC HTTP routes", () => {
  const repo = createInMemoryUserRepo();
  const authService = createAuthService({
    repo,
    jwtSecret: TEST_SECRET,
    jwtExpiresIn: "1h",
    bcryptRounds: 4,
  });

  let server: Server;
  let baseUrl: string;

  async function requestJson(
    path: string,
    options: { method?: string; token?: string; body?: unknown; rawBody?: string } = {},
  ) {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body !== undefined || options.rawBody !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, data };
  }

  beforeAll(async () => {
    const now = new Date().toISOString();
    const demoMatch: MatchRecord = {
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
    const mem = createInMemoryMatchStore([demoMatch]);
    const matchRepo: MatchRepository = {
      async ensureDemoMatch() {},
      async listMatches() {
        return Array.from(mem.matches.values());
      },
      async getMatchById(id) {
        return mem.matches.get(id) ?? null;
      },
      async getBallsSince(id, sinceSeq) {
        return (mem.balls.get(id) ?? []).filter((b) => b.seq > sinceSeq);
      },
      async getBallsForInnings(id, innings, afterSeq) {
        return (mem.balls.get(id) ?? []).filter((b) => b.innings === innings && b.seq > afterSeq);
      },
    };
    const predictionService = createPredictionService({
      withTransaction: () => {
        throw new Error("Unused in auth.test.ts");
      },
      getMatchById: async () => null,
      getLeaderboard: async () => [],
    });
    const chatService = createChatService({
      repo: {
        getMatchById: async () => null,
        insertMessage: async () => {
          throw new Error("Unused in auth.test.ts");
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
      matchService: createMatchService(matchRepo),
      simulatorService: createSimulatorService({ store: mem.store }),
      predictionService,
      chatService,
      askMatchService,
      inningsSummaryService,
      jwtSecret: TEST_SECRET,
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    repo.clear();
    await authService.ensureAdminUser({
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      name: "Match Admin",
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("GET /api/health returns 200 ok", async () => {
    const res = await requestJson("/api/health");
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ status: "ok" });
  });

  it("handles signup -> login flow and enforces fan role on signup", async () => {
    const signup = await requestJson("/api/auth/signup", {
      method: "POST",
      body: {
        email: "fan@krikbuzz.test",
        password: "TestPassword123!",
        name: "Contract Fan",
        role: "admin",
      },
    });
    expect(signup.status).toBe(201);
    expect(typeof signup.data?.token).toBe("string");
    expect(signup.data?.user).toEqual({
      id: expect.any(String),
      email: "fan@krikbuzz.test",
      name: "Contract Fan",
      role: "fan",
    });

    const dup = await requestJson("/api/auth/signup", {
      method: "POST",
      body: {
        email: "FAN@krikbuzz.test",
        password: "TestPassword123!",
        name: "Duplicate Fan",
      },
    });
    expect(dup.status).toBe(409);

    const login = await requestJson("/api/auth/login", {
      method: "POST",
      body: { email: "fan@krikbuzz.test", password: "TestPassword123!" },
    });
    expect(login.status).toBe(200);
    expect(typeof login.data?.token).toBe("string");
    expect(login.data?.user).toEqual(signup.data?.user);

    const badPass = await requestJson("/api/auth/login", {
      method: "POST",
      body: { email: "fan@krikbuzz.test", password: "WrongPassword!" },
    });
    expect(badPass.status).toBe(401);
  });

  it("returns 400 on invalid signup input and malformed JSON", async () => {
    const invalid = await requestJson("/api/auth/signup", {
      method: "POST",
      body: { email: "bad", password: "123", name: "" },
    });
    expect(invalid.status).toBe(400);

    const malformed = await requestJson("/api/auth/login", {
      method: "POST",
      rawBody: "{not valid json",
    });
    expect(malformed.status).toBe(400);
  });

  it("enforces RBAC on POST /api/matches/:id/simulate (401 unauth, 403 fan, 200 admin)", async () => {
    // 1. Unauthenticated -> 401
    const unauth = await requestJson("/api/matches/demo/simulate", { method: "POST" });
    expect(unauth.status).toBe(401);

    // 2. Forged token signed with wrong secret claiming admin -> 401
    const forgedToken = signAuthToken(
      { id: randomUUID(), email: "fake@evil.test", name: "Fake", role: "admin" },
      { secret: "wrong-secret-key-for-forgery-test", expiresIn: "1h" },
    );
    const forged = await requestJson("/api/matches/demo/simulate", {
      method: "POST",
      token: forgedToken,
    });
    expect(forged.status).toBe(401);

    // 3. Authenticated fan -> 403
    const fanSignup = await requestJson("/api/auth/signup", {
      method: "POST",
      body: { email: "fan2@krikbuzz.test", password: "TestPassword123!", name: "Fan Two" },
    });
    const fanRes = await requestJson("/api/matches/demo/simulate", {
      method: "POST",
      token: fanSignup.data?.token as string,
    });
    expect(fanRes.status).toBe(403);

    // 4. Authenticated admin -> 200 (with empty body and optional JSON body)
    const adminLogin = await requestJson("/api/auth/login", {
      method: "POST",
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(adminLogin.status).toBe(200);
    expect((adminLogin.data?.user as { role: string }).role).toBe("admin");

    const adminResEmpty = await requestJson("/api/matches/demo/simulate", {
      method: "POST",
      token: adminLogin.data?.token as string,
    });
    expect(adminResEmpty.status).toBe(200);

    const adminResBody = await requestJson("/api/matches/demo/simulate", {
      method: "POST",
      token: adminLogin.data?.token as string,
      body: { runsBatter: 4 },
    });
    expect(adminResBody.status).toBe(200);
    expect(adminResBody.data?.matchId).toBe("demo");
  });
});
