import dotenv from "dotenv";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closePool, createPool } from "./db.js";
import { createAuthService, createPgUserRepository } from "./services/authService.js";
import { createMatchService, createPgMatchRepository } from "./services/matchService.js";
import {
  buildPredictionTxFromClient,
  createPgPredictionStore,
  createPredictionService,
  scoreCompletedOverInTx,
} from "./services/predictionService.js";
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

  // Declare wsHub lazily via closure so simulatorService -> wsHub has no circular dependency.
  let wsHub: ReturnType<typeof createWsHub> | null = null;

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
      wsHub?.broadcastBall(event);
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
