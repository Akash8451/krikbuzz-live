import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createAuthRouter } from "./routes/auth.js";
import { createMatchesRouter } from "./routes/matches.js";
import type { AuthService } from "./services/authService.js";
import type { ChatService } from "./services/chatService.js";
import type { InningsSummaryService } from "./services/inningsSummaryService.js";
import type { MatchService } from "./services/matchService.js";
import type { AskMatchService } from "./services/matchStatsService.js";
import type { PredictionService } from "./services/predictionService.js";
import type { SimulatorService } from "./services/simulatorService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_DIST_DIR = path.resolve(__dirname, "../../web/dist");

export interface AppDependencies {
  authService: AuthService;
  matchService: MatchService;
  simulatorService: SimulatorService;
  predictionService: PredictionService;
  chatService: ChatService;
  askMatchService: AskMatchService;
  inningsSummaryService: InningsSummaryService;
  jwtSecret: string;
  webDistDir?: string;
}

export function createApp({
  authService,
  matchService,
  simulatorService,
  predictionService,
  chatService,
  askMatchService,
  inningsSummaryService,
  jwtSecret,
  webDistDir = DEFAULT_WEB_DIST_DIR,
}: AppDependencies): Express {
  const app = express();
  app.use(cors());
  app.use(express.json());

  // M0: Required health contract
  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  // M1–M7a: Auth, RBAC, matches, replay, predictions, leaderboard, chat, ask, summaries, simulate
  const { requireAuth, requireRole } = createAuthMiddleware(jwtSecret);
  app.use("/api/auth", createAuthRouter(authService));
  app.use(
    "/api/matches",
    createMatchesRouter({
      requireAuth,
      requireRole,
      matchService,
      simulatorService,
      predictionService,
      chatService,
      askMatchService,
      inningsSummaryService,
    }),
  );

  // Return JSON 404 for unknown /api routes instead of falling through to the SPA shell.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found", code: "NOT_FOUND" });
  });

  // Single-origin production serving: serve built web/dist statically when present.
  const indexHtmlPath = path.join(webDistDir, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    app.use(
      express.static(webDistDir, {
        index: "index.html",
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".webmanifest")) {
            res.setHeader("Content-Type", "application/manifest+json");
          } else if (filePath.endsWith("sw.js")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      }),
    );

    // SPA fallback for GET/HEAD non-/api and non-/ws routes.
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        next();
        return;
      }
      if (
        req.path === "/api" ||
        req.path.startsWith("/api/") ||
        req.path === "/ws" ||
        req.path.startsWith("/ws/")
      ) {
        next();
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  // Malformed JSON payload handler
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      typeof err === "object" &&
      err !== null &&
      "type" in err &&
      (err as { type?: unknown }).type === "entity.parse.failed"
    ) {
      res.status(400).json({ error: "Invalid JSON payload", code: "INVALID_JSON" });
      return;
    }
    next(err);
  });

  // Generic error handler without leaking internals
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[krikbuzz-server] unhandled error:", err);
    res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" });
  });

  return app;
}
