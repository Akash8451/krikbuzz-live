import { Router, type RequestHandler } from "express";
import { z, ZodError } from "zod";
import type { UserRole } from "../services/authService.js";
import { ChatError, type ChatService } from "../services/chatService.js";
import type { InningsSummaryService } from "../services/inningsSummaryService.js";
import { MatchError, type MatchService } from "../services/matchService.js";
import type { AskMatchService } from "../services/matchStatsService.js";
import type { PredictionService } from "../services/predictionService.js";
import {
  simulateBallOverrideSchema,
  type SimulatorService,
} from "../services/simulatorService.js";

const matchIdSchema = z.string().trim().min(1).max(100);
const sinceQuerySchema = z.preprocess(
  (value) => (value === undefined || value === "" ? "0" : value),
  z
    .string()
    .regex(/^\d+$/, "since must be a non-negative integer")
    .transform((value) => Number.parseInt(value, 10))
    .refine((value) => Number.isSafeInteger(value), "since is out of range"),
);

export interface MatchesRouterDeps {
  requireAuth: RequestHandler;
  requireRole: (...roles: UserRole[]) => RequestHandler;
  matchService: MatchService;
  simulatorService: SimulatorService;
  predictionService: PredictionService;
  chatService: ChatService;
  askMatchService: AskMatchService;
  inningsSummaryService: InningsSummaryService;
}

function getParamId(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function formatZodIssues(err: ZodError) {
  return err.issues.map((issue) => ({
    field: issue.path.join("."),
    message: issue.message,
  }));
}

export function createMatchesRouter({
  requireAuth,
  requireRole,
  matchService,
  simulatorService,
  predictionService,
  chatService,
  askMatchService,
  inningsSummaryService,
}: MatchesRouterDeps): Router {
  const router = Router();

  // M2: List matches (always includes 'demo') with deterministic current-innings scorecard
  router.get("/", async (_req, res, next) => {
    try {
      const matches = await matchService.listMatches();
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  });

  // M2: Replay balls strictly ordered by seq > since
  router.get("/:id/balls", async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      const rawSince = Array.isArray(req.query.since) ? req.query.since[0] : req.query.since;
      const sinceResult = sinceQuerySchema.safeParse(rawSince);
      if (!sinceResult.success) {
        res.status(400).json({
          error: "Invalid since query parameter",
          code: "VALIDATION_ERROR",
          details: formatZodIssues(sinceResult.error),
        });
        return;
      }

      const balls = await matchService.getBallsSince(idResult.data, sinceResult.data);
      res.status(200).json({ balls });
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // M4: Submit over runs bucket prediction (locked server-side once over starts, 1 per user per over)
  router.post("/:id/predictions", requireAuth, async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      if (!req.user) {
        res.status(401).json({ error: "Authentication required", code: "MISSING_TOKEN" });
        return;
      }

      const prediction = await predictionService.submitPrediction(
        idResult.data,
        req.user.id,
        req.body ?? {},
      );
      res.status(201).json({ prediction });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({
          error: "Validation failed",
          code: "VALIDATION_ERROR",
          details: formatZodIssues(err),
        });
        return;
      }
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // M4: Match leaderboard ranked by total awarded points
  router.get("/:id/leaderboard", async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      const leaderboard = await predictionService.getLeaderboard(idResult.data);
      res.status(200).json({ leaderboard });
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // M5: Fetch latest 50 chat messages in chronological order
  router.get("/:id/chat", async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      const messages = await chatService.getMessages(idResult.data);
      res.status(200).json({ messages });
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // M5: Moderated & rate-limited fan chat (5 msgs/10s -> 429, abusive -> 422)
  router.post("/:id/chat", requireAuth, async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      if (!req.user) {
        res.status(401).json({ error: "Authentication required", code: "MISSING_TOKEN" });
        return;
      }

      const message = await chatService.postMessage(idResult.data, req.user.id, req.body ?? {});
      res.status(201).json({ message });
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({
          error: "Validation failed",
          code: "VALIDATION_ERROR",
          details: formatZodIssues(err),
        });
        return;
      }
      if (err instanceof ChatError) {
        if (err.statusCode === 429 && err.details?.retryAfterMs) {
          res.setHeader("Retry-After", String(Math.ceil(err.details.retryAfterMs / 1000)));
        }
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          ...(err.details?.category ? { category: err.details.category } : {}),
          ...(err.details?.reason ? { reason: err.details.reason } : {}),
          ...(err.details?.retryAfterMs ? { retryAfterMs: err.details.retryAfterMs } : {}),
        });
        return;
      }
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // G2: Fetch grounded AI innings summaries for a match
  router.get("/:id/summaries", async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      const summaries = await inningsSummaryService.getSummaries(idResult.data);
      res.status(200).json({ summaries });
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // M6b: Grounded "Ask the match" Q&A (public or optional Bearer; strictly DB-grounded)
  router.post("/:id/ask", async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      const { answer } = await askMatchService.askMatch(idResult.data, req.body ?? {});
      res.status(200).json({ answer });
    } catch (err) {
      if (err instanceof ZodError) {
        const message = err.issues[0]?.message ?? "Please ask a plain-text question about the match.";
        res.status(400).json({
          error: message,
          code: "VALIDATION_ERROR",
          details: formatZodIssues(err),
        });
        return;
      }
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  // M1/M2: Admin-only ball emission / simulation control
  router.post("/:id/simulate", requireAuth, requireRole("admin"), async (req, res, next) => {
    try {
      const idResult = matchIdSchema.safeParse(getParamId(req.params.id));
      if (!idResult.success) {
        res.status(400).json({ error: "Invalid match id", code: "VALIDATION_ERROR" });
        return;
      }

      const bodyResult = simulateBallOverrideSchema.optional().safeParse(req.body ?? undefined);
      if (!bodyResult.success) {
        res.status(400).json({
          error: "Invalid simulate payload",
          code: "VALIDATION_ERROR",
          details: formatZodIssues(bodyResult.error),
        });
        return;
      }

      const event = await simulatorService.emitNextBall(idResult.data, bodyResult.data);
      res.status(200).json({
        status: "ok",
        matchId: event.matchId,
        seq: event.seq,
        emittedAt: event.emittedAt,
        ball: event.ball,
        scorecard: event.scorecard,
        inningsEnded: event.inningsEnded,
        cycleReset: event.cycleReset,
      });
    } catch (err) {
      if (err instanceof MatchError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  return router;
}
