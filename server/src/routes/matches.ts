import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { UserRole } from "../services/authService.js";

const matchIdSchema = z.string().trim().min(1).max(100);
const simulatePayloadSchema = z.object({}).passthrough().optional();

export interface MatchesRouterDeps {
  requireAuth: RequestHandler;
  requireRole: (...roles: UserRole[]) => RequestHandler;
}

export function createMatchesRouter({ requireAuth, requireRole }: MatchesRouterDeps): Router {
  const router = Router();

  // M1: Enforce admin-only access on /simulate (simulator engine arrives in M2).
  router.post("/:id/simulate", requireAuth, requireRole("admin"), (req, res) => {
    const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const idResult = matchIdSchema.safeParse(rawId);
    if (!idResult.success) {
      res.status(400).json({
        error: "Invalid match id",
        code: "VALIDATION_ERROR",
      });
      return;
    }

    const bodyResult = simulatePayloadSchema.safeParse(req.body);
    if (!bodyResult.success) {
      res.status(400).json({
        error: "Invalid simulate payload",
        code: "VALIDATION_ERROR",
      });
      return;
    }

    res.status(200).json({
      status: "ok",
      matchId: idResult.data,
      authorizedBy: req.user?.role,
      simulatorActive: false,
      message: "Admin access verified; ball simulator engine will be wired in M2.",
    });
  });

  return router;
}
