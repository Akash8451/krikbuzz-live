import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  AuthError,
  createAuthService,
  type CreateUserInput,
  hashPassword,
  signAuthToken,
  type UserRecord,
  type UserRepository,
  verifyAuthToken,
  verifyPassword,
} from "./authService.js";
import { loadConfig } from "../config.js";

const TEST_SECRET = "test-jwt-secret-that-is-plenty-long";

function createInMemoryUserRepo(): UserRepository & { rows: Map<string, UserRecord> } {
  const rows = new Map<string, UserRecord>();
  return {
    rows,
    async findByEmail(email: string) {
      return rows.get(email) ?? null;
    },
    async createUser(input: CreateUserInput) {
      if (rows.has(input.email)) {
        throw new AuthError(409, "EMAIL_TAKEN", "An account with this email already exists");
      }
      const record: UserRecord = {
        id: randomUUID(),
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        role: input.role,
        createdAt: new Date(),
      };
      rows.set(input.email, record);
      return record;
    },
  };
}

describe("loadConfig", () => {
  it("parses valid environment config and normalizes admin email", () => {
    const cfg = loadConfig({
      PORT: "4001",
      NODE_ENV: "development",
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
      JWT_SECRET: TEST_SECRET,
      JWT_EXPIRES_IN: "1d",
      ADMIN_EMAIL: " Admin@Krikbuzz.Live ",
      ADMIN_PASSWORD: "AdminPassword123!",
      ADMIN_NAME: "Root Admin",
    });

    expect(cfg.port).toBe(4001);
    expect(cfg.admin).toEqual({
      email: "admin@krikbuzz.live",
      password: "AdminPassword123!",
      name: "Root Admin",
    });
  });

  it("rejects placeholder JWT_SECRET in production", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
        JWT_SECRET: "replace-with-a-long-random-secret",
      }),
    ).toThrow(/placeholder/i);
  });

  it("rejects setting only one of ADMIN_EMAIL / ADMIN_PASSWORD", () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: "postgres://u:p@localhost:5432/db",
        JWT_SECRET: TEST_SECRET,
        ADMIN_EMAIL: "admin@krikbuzz.live",
      }),
    ).toThrow(/ADMIN_EMAIL and ADMIN_PASSWORD/);
  });
});

describe("authService", () => {
  it("hashes passwords with bcrypt and verifies accurately", async () => {
    const hash = await hashPassword("StrongPass123!", 4);
    expect(hash).not.toBe("StrongPass123!");
    expect(hash.startsWith("$2")).toBe(true);
    expect(await verifyPassword("StrongPass123!", hash)).toBe(true);
    expect(await verifyPassword("WrongPass123!", hash)).toBe(false);
  });

  it("signup normalizes email, hashes password, forces fan role, and returns signed JWT", async () => {
    const repo = createInMemoryUserRepo();
    const authService = createAuthService({
      repo,
      jwtSecret: TEST_SECRET,
      jwtExpiresIn: "1h",
      bcryptRounds: 4,
    });

    const result = await authService.signup({
      email: "  Fan@Example.COM ",
      password: "TestPassword123!",
      name: "  Aarav  ",
      role: "admin", // caller attempt to self-escalate must be ignored
    });

    expect(result.user).toEqual({
      id: expect.any(String),
      email: "fan@example.com",
      name: "Aarav",
      role: "fan",
    });
    expect("passwordHash" in result.user).toBe(false);
    expect("password_hash" in result.user).toBe(false);

    const stored = repo.rows.get("fan@example.com");
    expect(stored?.role).toBe("fan");
    expect(stored?.passwordHash).not.toBe("TestPassword123!");
    expect(await verifyPassword("TestPassword123!", stored!.passwordHash)).toBe(true);

    const verified = verifyAuthToken(result.token, TEST_SECRET);
    expect(verified).toEqual(result.user);
  });

  it("signup rejects duplicate email (case-insensitive) with 409", async () => {
    const repo = createInMemoryUserRepo();
    const authService = createAuthService({ repo, jwtSecret: TEST_SECRET, bcryptRounds: 4 });

    await authService.signup({
      email: "fan@example.com",
      password: "TestPassword123!",
      name: "First Fan",
    });

    await expect(
      authService.signup({
        email: "FAN@example.com",
        password: "OtherPassword123!",
        name: "Second Fan",
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "EMAIL_TAKEN" });
  });

  it("signup rejects invalid inputs and >72 byte passwords with ZodError", async () => {
    const repo = createInMemoryUserRepo();
    const authService = createAuthService({ repo, jwtSecret: TEST_SECRET, bcryptRounds: 4 });

    await expect(
      authService.signup({ email: "not-an-email", password: "short", name: "" }),
    ).rejects.toBeInstanceOf(ZodError);

    await expect(
      authService.signup({
        email: "long@example.com",
        password: "a".repeat(73),
        name: "Long Pass",
      }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it("login succeeds with valid credentials and rejects wrong password or unknown email identically", async () => {
    const repo = createInMemoryUserRepo();
    const authService = createAuthService({ repo, jwtSecret: TEST_SECRET, bcryptRounds: 4 });

    const created = await authService.signup({
      email: "fan@example.com",
      password: "TestPassword123!",
      name: "Fan User",
    });

    const loggedIn = await authService.login({
      email: "  FAN@Example.com ",
      password: "TestPassword123!",
    });
    expect(loggedIn.user).toEqual(created.user);
    expect(verifyAuthToken(loggedIn.token, TEST_SECRET)).toEqual(created.user);

    await expect(
      authService.login({ email: "fan@example.com", password: "WrongPassword!" }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "INVALID_CREDENTIALS",
      message: "Invalid email or password",
    });

    await expect(
      authService.login({ email: "missing@example.com", password: "TestPassword123!" }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "INVALID_CREDENTIALS",
      message: "Invalid email or password",
    });
  });

  it("verifyAuthToken rejects tampered, wrong-secret, expired, and malformed tokens", () => {
    const user = {
      id: randomUUID(),
      email: "user@example.com",
      name: "User",
      role: "fan" as const,
    };

    const valid = signAuthToken(user, { secret: TEST_SECRET, expiresIn: "1h" });
    expect(() => verifyAuthToken(valid, "different-secret-that-is-also-long")).toThrow(AuthError);
    expect(() => verifyAuthToken(`${valid}tampered`, TEST_SECRET)).toThrow(AuthError);

    const expired = signAuthToken(user, { secret: TEST_SECRET, expiresIn: "-1s" });
    expect(() => verifyAuthToken(expired, TEST_SECRET)).toThrow(/expired/i);

    const badPayload = jwt.sign({ sub: "1", email: "x@y.com", name: "X", role: "superadmin" }, TEST_SECRET, {
      algorithm: "HS256",
    });
    expect(() => verifyAuthToken(badPayload, TEST_SECRET)).toThrow(AuthError);
  });

  it("ensureAdminUser seeds idempotently and refuses silent role escalation", async () => {
    const repo = createInMemoryUserRepo();
    const authService = createAuthService({ repo, jwtSecret: TEST_SECRET, bcryptRounds: 4 });

    const first = await authService.ensureAdminUser({
      email: "admin@krikbuzz.live",
      password: "AdminPassword123!",
      name: "Match Admin",
    });
    expect(first.created).toBe(true);
    expect(first.conflict).toBe(false);
    expect(first.user.role).toBe("admin");

    const second = await authService.ensureAdminUser({
      email: "admin@krikbuzz.live",
      password: "DifferentPassword123!",
      name: "Match Admin",
    });
    expect(second.created).toBe(false);
    expect(second.conflict).toBe(false);
    expect(second.user.id).toBe(first.user.id);

    // Existing password hash must remain unchanged on idempotent re-seed.
    const adminLogin = await authService.login({
      email: "admin@krikbuzz.live",
      password: "AdminPassword123!",
    });
    expect(adminLogin.user.role).toBe("admin");

    // Existing fan account with the same email must NOT be silently promoted.
    await authService.signup({
      email: "existingfan@krikbuzz.live",
      password: "FanPassword123!",
      name: "Existing Fan",
    });
    const conflictResult = await authService.ensureAdminUser({
      email: "existingfan@krikbuzz.live",
      password: "AdminPassword123!",
      name: "Attempted Admin",
    });
    expect(conflictResult.created).toBe(false);
    expect(conflictResult.conflict).toBe(true);
    expect(conflictResult.user.role).toBe("fan");
  });
});
