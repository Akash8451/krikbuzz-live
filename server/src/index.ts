import dotenv from "dotenv";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closePool, createPool } from "./db.js";
import { createAuthService, createPgUserRepository } from "./services/authService.js";
import { createMatchService, createPgMatchRepository } from "./services/matchService.js";
import { createPgSimulatorStore, createSimulatorService } from "./services/simulatorService.js";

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

  const simulatorService = createSimulatorService({
    store: createPgSimulatorStore(pool),
    intervalMs: config.simulatorIntervalMs,
    demoMatchId: "demo",
  });

  if (config.simulatorEnabled) {
    simulatorService.start();
    console.log(
      `[krikbuzz-server] demo simulator started (interval=${config.simulatorIntervalMs}ms)`,
    );
  } else {
    console.log("[krikbuzz-server] demo simulator disabled via SIMULATOR_ENABLED=false");
  }

  const app = createApp({
    authService,
    matchService,
    simulatorService,
    jwtSecret: config.jwtSecret,
  });
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws, req) => {
    const url = new URL(req.url || "/ws", `http://${req.headers.host}`);
    const matchId = url.searchParams.get("matchId") || "demo";
    const since = Number(url.searchParams.get("since") || "0");
    ws.send(JSON.stringify({ type: "connected", matchId, since }));
  });

  server.listen(config.port, () => {
    console.log(`[krikbuzz-server] listening on http://localhost:${config.port}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[krikbuzz-server] received ${signal}, shutting down...`);
    simulatorService.stop();
    wss.close();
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
