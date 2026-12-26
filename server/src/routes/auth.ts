import { Router } from "express";
import { ZodError } from "zod";
import { AuthError, type AuthService } from "../services/authService.js";

function formatZodIssues(err: ZodError) {
  return err.issues.map((issue) => ({
    field: issue.path.join("."),
    message: issue.message,
  }));
}

export function createAuthRouter(authService: AuthService): Router {
  const router = Router();

  router.post("/signup", async (req, res, next) => {
    try {
      const result = await authService.signup(req.body ?? {});
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({
          error: "Validation failed",
          code: "VALIDATION_ERROR",
          details: formatZodIssues(err),
        });
        return;
      }
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  router.post("/login", async (req, res, next) => {
    try {
      const result = await authService.login(req.body ?? {});
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({
          error: "Validation failed",
          code: "VALIDATION_ERROR",
          details: formatZodIssues(err),
        });
        return;
      }
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next(err);
    }
  });

  return router;
}
