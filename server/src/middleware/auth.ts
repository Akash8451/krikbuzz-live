import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  AuthError,
  type PublicUser,
  type UserRole,
  verifyAuthToken,
} from "../services/authService.js";

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

export function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const parts = headerValue.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  if (parts[0].toLowerCase() !== "bearer") return null;
  const token = parts[1].trim();
  return token.length > 0 ? token : null;
}

export function createAuthMiddleware(jwtSecret: string) {
  const requireAuth: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: "Authentication required", code: "MISSING_TOKEN" });
      return;
    }

    try {
      req.user = verifyAuthToken(token, jwtSecret);
      next();
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(401).json({ error: "Invalid authentication token", code: "INVALID_TOKEN" });
    }
  };

  const requireRole = (...allowedRoles: UserRole[]): RequestHandler => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.user) {
        res.status(401).json({ error: "Authentication required", code: "MISSING_TOKEN" });
        return;
      }
      if (!allowedRoles.includes(req.user.role)) {
        res.status(403).json({
          error: "Forbidden: insufficient permissions",
          code: "INSUFFICIENT_ROLE",
        });
        return;
      }
      next();
    };
  };

  return {
    requireAuth,
    requireRole,
  };
}
