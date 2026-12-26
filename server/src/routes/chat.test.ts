import { randomUUID } from "node:crypto";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createApp } from "../app.js";
import {
  AuthError,
  createAuthService,
  type CreateUserInput,
  type UserRecord,
  type UserRepository,
} from "../services/authService.js";
import {
  type ChatMessage,
  type ChatRepository,
  createChatService,
} from "../services/chatService.js";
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
import { createSimulatorService } from "../services/simulatorService.js";
import { createWsHub, type WsHub } from "../ws/wsHub.js";

const TEST_SECRET = "chat-route-test-jwt-secret-123456";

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

describe("M5 Moderated Fan Chat, Rate Limiting & WS Broadcast", () => {
  const users = new Map<string, UserRecord>();
  const matches = new Map<string, MatchRecord>();
  const messages: Array<ChatMessage & { matchId: string }> = [];
  let nextMsgId = 1;
  let rateLimiter = createInMemoryRateLimiter({ limit: 5, windowMs: 10_000 });

  const userRepo: UserRepository = {
    async findByEmail(email) {
      for (const u of users.values()) if (u.email === email) return u;
      return null;
    },
    async createUser(input: CreateUserInput) {
      for (const u of users.values()) {
        if (u.email === input.email) throw new AuthError(409, "EMAIL_TAKEN", "Taken");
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

  const chatRepo: ChatRepository = {
    async getMatchById(matchId) {
      return matches.get(matchId) ?? null;
    },
    async insertMessage(input) {
      const msg: ChatMessage = {
        id: nextMsgId++,
        userId: input.userId,
        user: users.get(input.userId)?.name ?? "Fan",
        text: input.text,
        createdAt: new Date().toISOString(),
      };
      messages.push({ ...msg, matchId: input.matchId });
      return msg;
    },
    async getLatestMessages(matchId, limit) {
      return messages
        .filter((m) => m.matchId === matchId)
        .slice(-limit)
        .map(({ matchId: _m, ...rest }) => rest);
    },
  };

  const matchRepo: MatchRepository = {
    async ensureDemoMatch() {},
    async listMatches() {
      return Array.from(matches.values());
    },
    async getMatchById(id) {
      return matches.get(id) ?? null;
    },
    async getBallsSince() {
      return [];
    },
    async getBallsForInnings() {
      return [];
    },
  };

  const authService = createAuthService({
    repo: userRepo,
    jwtSecret: TEST_SECRET,
    bcryptRounds: 4,
  });
  const baseLlm = createLlmService();
  const moderateSpy = vi.spyOn(baseLlm, "moderateMessage");

  let wsHub!: WsHub;
  let server: Server;
  let baseUrl: string;
  let wsUrl: string;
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
    return { status: res.status, data, headers: res.headers };
  }

  beforeAll(async () => {
    fanToken = (
      await authService.signup({
        email: "chatter@krikbuzz.test",
        password: "Password123!",
        name: "Aarav",
      })
    ).token;

    const matchService = createMatchService(matchRepo);
    const predictionService = createPredictionService({
      withTransaction: () => {
        throw new Error("Unused");
      },
      getMatchById: async () => null,
      getLeaderboard: async () => [],
    });
    const simulatorService = createSimulatorService({
      store: () => {
        throw new Error("Unused");
      },
    });
    const chatService = createChatService({
      repo: chatRepo,
      rateLimiter: { consume: (key) => rateLimiter.consume(key) },
      llmService: baseLlm,
      onChatPosted: (matchId, message) => wsHub?.broadcastChat(matchId, message),
    });

    const askMatchService = createAskMatchService({
      repo: { getMatchById: async () => null, getBallsAfterSeq: async () => [] },
      llmService: baseLlm,
    });
    const inningsSummaryService = createInningsSummaryService({
      summaryRepo: { upsertSummary: async () => { throw new Error("Unused"); }, getSummaries: async () => [] },
      statsRepo: { getMatchById: async () => null, getBallsAfterSeq: async () => [] },
      llmService: baseLlm,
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
    matches.set("demo", makeDemoMatch());
    messages.length = 0;
    nextMsgId = 1;
    rateLimiter = createInMemoryRateLimiter({ limit: 5, windowMs: 10_000 });
    moderateSpy.mockClear();
  });

  afterAll(async () => {
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("validates auth, text bounds, and unknown match", async () => {
    expect((await req("/api/matches/demo/chat", { method: "POST", body: { text: "hi" } })).status).toBe(401);
    expect((await req("/api/matches/demo/chat", { method: "POST", token: fanToken, body: { text: "   " } })).status).toBe(400);
    expect((await req("/api/matches/demo/chat", { method: "POST", token: fanToken, body: { text: "a".repeat(501) } })).status).toBe(400);
    expect((await req("/api/matches/missing/chat", { method: "POST", token: fanToken, body: { text: "hi" } })).status).toBe(404);
    expect((await req("/api/matches/missing/chat")).status).toBe(404);
  });

  it("approves valid chat, persists, broadcasts over WS, and returns latest 50 chronologically", async () => {
    const ws = new WebSocket(wsUrl);
    const chatFrames: Array<{ type: string; matchId: string; message: ChatMessage }> = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; matchId: string; message: ChatMessage };
      if (msg.type === "chat") chatFrames.push(msg);
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    const post = await req("/api/matches/demo/chat", {
      method: "POST",
      token: fanToken,
      body: { text: "  What a shot!  " },
    });
    expect(post.status).toBe(201);
    expect(post.data?.message).toMatchObject({
      id: 1,
      user: "Aarav",
      text: "What a shot!",
    });

    await new Promise((r) => setTimeout(r, 40));
    expect(chatFrames).toHaveLength(1);
    expect(chatFrames[0]).toMatchObject({
      type: "chat",
      matchId: "demo",
      message: { id: 1, user: "Aarav", text: "What a shot!" },
    });

    // Seed 55 messages directly to verify GET returns latest 50 in ascending chronological order
    for (let i = 2; i <= 55; i++) {
      messages.push({
        id: i,
        matchId: "demo",
        userId: "u1",
        user: "Aarav",
        text: `Msg ${i}`,
        createdAt: new Date(Date.now() + i * 10).toISOString(),
      });
    }
    const history = await req("/api/matches/demo/chat");
    expect(history.status).toBe(200);
    const list = history.data?.messages as ChatMessage[];
    expect(list).toHaveLength(50);
    expect(list[0].id).toBe(6);
    expect(list[49].id).toBe(55);

    ws.close();
  });

  it("blocks abusive text with 422 without persisting or broadcasting over WS", async () => {
    const ws = new WebSocket(wsUrl);
    const chatFrames: unknown[] = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string };
      if (msg.type === "chat") chatFrames.push(msg);
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    await new Promise((r) => setTimeout(r, 40));

    const abusive = await req("/api/matches/demo/chat", {
      method: "POST",
      token: fanToken,
      body: { text: "You are a pathetic idiot, go die!" },
    });
    expect(abusive.status).toBe(422);
    expect(abusive.data?.code).toBe("MODERATION_BLOCKED");

    await new Promise((r) => setTimeout(r, 40));
    expect(messages).toHaveLength(0);
    expect(chatFrames).toHaveLength(0);
    ws.close();
  });

  it("returns 429 on 6th message within 10s BEFORE calling moderation LLM", async () => {
    for (let i = 0; i < 5; i++) {
      const ok = await req("/api/matches/demo/chat", {
        method: "POST",
        token: fanToken,
        body: { text: `Great shot #${i}` },
      });
      expect(ok.status).toBe(201);
    }
    expect(moderateSpy).toHaveBeenCalledTimes(5);

    const sixth = await req("/api/matches/demo/chat", {
      method: "POST",
      token: fanToken,
      body: { text: "Great shot #5" },
    });
    expect(sixth.status).toBe(429);
    expect(sixth.headers.get("retry-after")).toBeTruthy();
    // Rate limit runs strictly before LLM moderation to prevent quota burn
    expect(moderateSpy).toHaveBeenCalledTimes(5);
  });
});
