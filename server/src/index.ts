import dotenv from "dotenv";
import { Redis } from "ioredis";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closePool, createPool } from "./db.js";
import { createAuthService, createPgUserRepository } from "./services/authService.js";
import { createChatService, createPgChatRepository } from "./services/chatService.js";
import { createCommentaryService, createPgCommentaryRepository } from "./services/commentaryService.js";
import { createLlmService } from "./services/llmService.js";
import { createMatchService, createPgMatchRepository } from "./services/matchService.js";
import { createAskMatchService, createPgMatchStatsRepository } from "./services/matchStatsService.js";
import {
  buildPredictionTxFromClient,
  createPgPredictionStore,
  createPredictionService,
  scoreCompletedOverInTx,
} from "./services/predictionService.js";
import { createInMemoryRateLimiter, createRedisRateLimiter } from "./services/rateLimiter.js";
import { createPgSimulatorStore, createSimulatorService } from "./services/simulatorService.js";
import { createWsHub } from "./ws/wsHub.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load server/.env or cwd .env first, then fall back to repo root .env without overriding explicit env vars.
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, "../../.env"), override: false });

async function main() {
  const config = loadConfig(process.env);
  const pool = createPool(config.databaseUrl);
  const userRepo = createPgUserRepository(pool);
  const authService = createAuthService({
    repo: userRepo,
    jwtSecret: config.jwtSecret,
    jwtExpiresIn: config.jwtExpiresIn,
    bcryptRounds: config.bcryptRounds,
  });

  if (config.admin) {
    const seedResult = await authService.ensureAdminUser(config.admin);
    if (seedResult.created) {
      console.log(`[krikbuzz-server] seeded admin user: ${seedResult.user.email}`);
    } else if (seedResult.conflict) {
      console.warn(
        `[krikbuzz-server] ADMIN_EMAIL (${seedResult.user.email}) already exists with role '${seedResult.user.role}'; leaving role unchanged`,
      );
    } else {
      console.log(`[krikbuzz-server] admin user already exists: ${seedResult.user.email}`);
    }
  } else {
    console.warn("[krikbuzz-server] ADMIN_EMAIL/ADMIN_PASSWORD not set; skipping admin seed");
  }

  const matchRepo = createPgMatchRepository(pool);
  const matchService = createMatchService(matchRepo);
  await matchService.ensureDemoMatch();

  const predictionService = createPredictionService(createPgPredictionStore(pool));

  // M5: Redis sliding-window rate limiter (5 msgs / 10s per user) with in-memory fallback.
  const inMemoryLimiter = createInMemoryRateLimiter({
    limit: 5,
    windowMs: 10_000,
    keyPrefix: "chat:rl:",
  });
  let redis: Redis | null = null;
  let rateLimiter = inMemoryLimiter;
  if (config.redisUrl) {
    redis = new Redis(config.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
    });
    redis.on("error", (err) => {
      console.warn("[krikbuzz-redis] error:", err.message);
    });
    try {
      await redis.connect();
      await redis.ping();
      rateLimiter = createRedisRateLimiter(redis, {
        limit: 5,
        windowMs: 10_000,
        keyPrefix: "chat:rl:",
        fallback: inMemoryLimiter,
      });
      console.log("[krikbuzz-server] Redis rate limiter connected");
    } catch (err) {
      console.warn(
        "[krikbuzz-server] Redis unavailable at startup; using in-memory chat rate limiter fallback:",
        err instanceof Error ? err.message : err,
      );
      rateLimiter = createRedisRateLimiter(redis, {
        limit: 5,
        windowMs: 10_000,
        keyPrefix: "chat:rl:",
        fallback: inMemoryLimiter,
      });
    }
  } else {
    console.warn("[krikbuzz-server] REDIS_URL not set; using in-memory chat rate limiter");
  }

  const llmService = createLlmService(config.llm);
  console.log(
    `[krikbuzz-server] LLM service ready (provider=${llmService.provider}, model=${llmService.model}, configured=${llmService.isConfigured()})`,
  );

  // Declare wsHub lazily via closure so services -> wsHub have no circular dependency.
  let wsHub: ReturnType<typeof createWsHub> | null = null;

  const chatService = createChatService({
    repo: createPgChatRepository(pool),
    rateLimiter,
    llmService,
    onChatPosted: (matchId, message) => {
      wsHub?.broadcastChat(matchId, message);
    },
  });

  const commentaryService = createCommentaryService({
    repo: createPgCommentaryRepository(pool),
    llmService,
    onCommentaryReady: (matchId, seq, text) => {
      wsHub?.broadcastCommentary(matchId, seq, text);
    },
  });

  const askMatchService = createAskMatchService({
    repo: createPgMatchStatsRepository(pool),
    llmService,
  });

  const simulatorService = createSimulatorService({
    store: createPgSimulatorStore(pool, {
      onOverCompletedInTx: async (client, info) => {
        const result = await scoreCompletedOverInTx(buildPredictionTxFromClient(client), info);
        return { scoredCount: result.scoredCount, leaderboard: result.leaderboard };
      },
    }),
    intervalMs: config.simulatorIntervalMs,
    demoMatchId: "demo",
    onBallEmitted: (event) => {
      // M3: Broadcast ball immediately; M6a: generate 1-line commentary asynchronously without blocking.
      wsHub?.broadcastBall(event);
      commentaryService.scheduleForBall(event);
    },
    onLeaderboardUpdated: (matchId, leaderboard) => {
      wsHub?.broadcastLeaderboard(matchId, leaderboard);
    },
  });

  const app = createApp({
    authService,
    matchService,
    simulatorService,
    predictionService,
    chatService,
    askMatchService,
    jwtSecret: config.jwtSecret,
  });
  const server = http.createServer(app);
  wsHub = createWsHub({ server, matchService });

  if (config.simulatorEnabled) {
    simulatorService.start();
    console.log(
      `[krikbuzz-server] demo simulator started (interval=${config.simulatorIntervalMs}ms)`,
    );
  } else {
    console.log("[krikbuzz-server] demo simulator disabled via SIMULATOR_ENABLED=false");
  }

  server.listen(config.port, () => {
    console.log(`[krikbuzz-server] listening on http://localhost:${config.port}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[krikbuzz-server] received ${signal}, shutting down...`);
    simulatorService.stop();
    await wsHub?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (redis) {
      await redis.quit().catch(() => redis?.disconnect());
    }
    await closePool(pool);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[krikbuzz-server] fatal startup error:", err);
  process.exit(1);
});
