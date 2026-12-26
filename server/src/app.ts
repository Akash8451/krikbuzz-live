import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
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

export interface AppDependencies {
  authService: AuthService;
  matchService: MatchService;
  simulatorService: SimulatorService;
  predictionService: PredictionService;
  chatService: ChatService;
  askMatchService: AskMatchService;
  inningsSummaryService: InningsSummaryService;
  jwtSecret: string;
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
}: AppDependencies): Express {
  const app = express();
  app.use(cors());
  app.use(express.json());

  // M0: Required health contract
  app.get("/api/health", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  // M1: Auth & RBAC; M2: Matches, ball replay, and admin simulate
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
