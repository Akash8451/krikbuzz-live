import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import type pg from "pg";
import { z } from "zod";

export const userRoleSchema = z.enum(["fan", "admin"]);
export type UserRole = z.infer<typeof userRoleSchema>;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface UserRecord extends PublicUser {
  passwordHash: string;
  createdAt?: Date;
}

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  createUser(input: CreateUserInput): Promise<UserRecord>;
}

export interface AuthResult {
  token: string;
  user: PublicUser;
}

export interface AdminSeedResult {
  created: boolean;
  conflict: boolean;
  user: PublicUser;
}

export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
}

export class AuthError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email address").max(254),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= 72,
      "Password must be at most 72 bytes",
    ),
  name: z.string().trim().min(1, "Name is required").max(80, "Name is too long"),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Invalid email address").max(254),
  password: z
    .string()
    .min(1, "Password is required")
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= 72,
      "Password must be at most 72 bytes",
    ),
});

export const seedAdminSchema = signupSchema;

const tokenPayloadSchema = z.object({
  sub: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1),
  role: userRoleSchema,
});

export function toPublicUser(record: UserRecord): PublicUser {
  return {
    id: record.id,
    email: record.email,
    name: record.name,
    role: record.role,
  };
}

export async function hashPassword(password: string, rounds = 10): Promise<string> {
  return bcrypt.hash(password, rounds);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signAuthToken(
  user: PublicUser,
  options: { secret: string; expiresIn: string },
): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };

  return jwt.sign(payload, options.secret, {
    algorithm: "HS256",
    expiresIn: options.expiresIn as SignOptions["expiresIn"],
  });
}

export function verifyAuthToken(token: string, secret: string): PublicUser {
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new AuthError(401, "TOKEN_EXPIRED", "Authentication token has expired");
    }
    throw new AuthError(401, "INVALID_TOKEN", "Invalid authentication token");
  }

  const parsed = tokenPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new AuthError(401, "INVALID_TOKEN", "Invalid authentication token payload");
  }

  return {
    id: parsed.data.sub,
    email: parsed.data.email,
    name: parsed.data.name,
    role: parsed.data.role,
  };
}

export function isUniqueViolation(err: unknown): boolean {
  if (err instanceof AuthError && err.code === "EMAIL_TAKEN") {
    return true;
  }
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

export interface AuthServiceOptions {
  repo: UserRepository;
  jwtSecret: string;
  jwtExpiresIn?: string;
  bcryptRounds?: number;
}

export function createAuthService(options: AuthServiceOptions) {
  const { repo, jwtSecret, jwtExpiresIn = "7d", bcryptRounds = 10 } = options;

  let dummyHashPromise: Promise<string> | null = null;
  const getDummyHash = (): Promise<string> => {
    if (!dummyHashPromise) {
      dummyHashPromise = hashPassword("krikbuzz-dummy-timing-guard", bcryptRounds);
    }
    return dummyHashPromise;
  };

  async function signup(rawInput: unknown): Promise<AuthResult> {
    const input = signupSchema.parse(rawInput);

    const existing = await repo.findByEmail(input.email);
    if (existing) {
      throw new AuthError(409, "EMAIL_TAKEN", "An account with this email already exists");
    }

    const passwordHash = await hashPassword(input.password, bcryptRounds);

    let created: UserRecord;
    try {
      // Role is always forced to 'fan' on public signup; callers cannot self-assign 'admin'.
      created = await repo.createUser({
        email: input.email,
        passwordHash,
        name: input.name,
        role: "fan",
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AuthError(409, "EMAIL_TAKEN", "An account with this email already exists");
      }
      throw err;
    }

    const user = toPublicUser(created);
    const token = signAuthToken(user, { secret: jwtSecret, expiresIn: jwtExpiresIn });
    return { token, user };
  }

  async function login(rawInput: unknown): Promise<AuthResult> {
    const input = loginSchema.parse(rawInput);

    const record = await repo.findByEmail(input.email);
    if (!record) {
      // Perform a dummy hash comparison to reduce user-enumeration timing signals.
      await verifyPassword(input.password, await getDummyHash());
      throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const passwordValid = await verifyPassword(input.password, record.passwordHash);
    if (!passwordValid) {
      throw new AuthError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const user = toPublicUser(record);
    const token = signAuthToken(user, { secret: jwtSecret, expiresIn: jwtExpiresIn });
    return { token, user };
  }

  async function ensureAdminUser(rawInput: unknown): Promise<AdminSeedResult> {
    const input = seedAdminSchema.parse(rawInput);

    const existing = await repo.findByEmail(input.email);
    if (existing) {
      return {
        created: false,
        conflict: existing.role !== "admin",
        user: toPublicUser(existing),
      };
    }

    const passwordHash = await hashPassword(input.password, bcryptRounds);
    try {
      const created = await repo.createUser({
        email: input.email,
        passwordHash,
        name: input.name,
        role: "admin",
      });
      return {
        created: true,
        conflict: false,
        user: toPublicUser(created),
      };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const afterRace = await repo.findByEmail(input.email);
        if (afterRace) {
          return {
            created: false,
            conflict: afterRace.role !== "admin",
            user: toPublicUser(afterRace),
          };
        }
      }
      throw err;
    }
  }

  return {
    signup,
    login,
    ensureAdminUser,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  created_at: Date;
}

function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export function createPgUserRepository(pool: pg.Pool): UserRepository {
  return {
    async findByEmail(email: string): Promise<UserRecord | null> {
      const result = await pool.query<UserRow>(
        `SELECT id, email, password_hash, name, role, created_at
         FROM users
         WHERE email = $1
         LIMIT 1`,
        [email],
      );
      const row = result.rows[0];
      return row ? mapUserRow(row) : null;
    },

    async createUser(input: CreateUserInput): Promise<UserRecord> {
      try {
        const result = await pool.query<UserRow>(
          `INSERT INTO users (email, password_hash, name, role)
           VALUES ($1, $2, $3, $4)
           RETURNING id, email, password_hash, name, role, created_at`,
          [input.email, input.passwordHash, input.name, input.role],
        );
        return mapUserRow(result.rows[0]);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AuthError(409, "EMAIL_TAKEN", "An account with this email already exists");
        }
        throw err;
      }
    },
  };
}
