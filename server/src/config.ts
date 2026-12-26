import { z } from "zod";

const PLACEHOLDER_JWT_SECRET = "replace-with-a-long-random-secret";

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  INSTANCE_ID: z.string().trim().min(1).max(80).default("ws-node"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  JWT_EXPIRES_IN: z.string().min(1).default("7d"),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(14).default(10),
  ADMIN_EMAIL: z.string().trim().email().optional(),
  ADMIN_PASSWORD: z.string().min(8).optional(),
  ADMIN_NAME: z.string().trim().min(1).max(80).default("Match Admin"),
  SIMULATOR_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(2500),
  REDIS_URL: z.string().min(1).optional(),
  LLM_PROVIDER: z.enum(["gemini", "openai"]).default("gemini"),
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_MODEL: z.string().min(1).optional(),
});

export interface AppConfig {
  port: number;
  nodeEnv: "development" | "test" | "production";
  instanceId: string;
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
  simulatorEnabled: boolean;
  simulatorIntervalMs: number;
  redisUrl?: string;
  llm: {
    provider: "gemini" | "openai";
    apiKey?: string;
    model?: string;
  };
  admin?: {
    email: string;
    password: string;
    name: string;
  };
}

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse({
    PORT: emptyToUndefined(env.PORT),
    NODE_ENV: emptyToUndefined(env.NODE_ENV),
    INSTANCE_ID: emptyToUndefined(env.INSTANCE_ID),
    DATABASE_URL: emptyToUndefined(env.DATABASE_URL),
    JWT_SECRET: emptyToUndefined(env.JWT_SECRET),
    JWT_EXPIRES_IN: emptyToUndefined(env.JWT_EXPIRES_IN),
    BCRYPT_ROUNDS: emptyToUndefined(env.BCRYPT_ROUNDS),
    ADMIN_EMAIL: emptyToUndefined(env.ADMIN_EMAIL),
    ADMIN_PASSWORD: emptyToUndefined(env.ADMIN_PASSWORD),
    ADMIN_NAME: emptyToUndefined(env.ADMIN_NAME),
    SIMULATOR_ENABLED: emptyToUndefined(env.SIMULATOR_ENABLED)?.toLowerCase(),
    SIMULATOR_INTERVAL_MS: emptyToUndefined(env.SIMULATOR_INTERVAL_MS),
    REDIS_URL: emptyToUndefined(env.REDIS_URL),
    LLM_PROVIDER: emptyToUndefined(env.LLM_PROVIDER)?.toLowerCase(),
    LLM_API_KEY: emptyToUndefined(env.LLM_API_KEY),
    LLM_MODEL: emptyToUndefined(env.LLM_MODEL),
  });

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;

  if (data.NODE_ENV === "production" && data.JWT_SECRET === PLACEHOLDER_JWT_SECRET) {
    throw new Error("JWT_SECRET must not use the placeholder value in production");
  }

  if (Boolean(data.ADMIN_EMAIL) !== Boolean(data.ADMIN_PASSWORD)) {
    throw new Error("Both ADMIN_EMAIL and ADMIN_PASSWORD must be provided together to seed the admin account");
  }

  return {
    port: data.PORT,
    nodeEnv: data.NODE_ENV,
    instanceId: data.INSTANCE_ID,
    databaseUrl: data.DATABASE_URL,
    jwtSecret: data.JWT_SECRET,
    jwtExpiresIn: data.JWT_EXPIRES_IN,
    bcryptRounds: data.BCRYPT_ROUNDS,
    simulatorEnabled: data.SIMULATOR_ENABLED,
    simulatorIntervalMs: data.SIMULATOR_INTERVAL_MS,
    redisUrl: data.REDIS_URL,
    llm: {
      provider: data.LLM_PROVIDER,
      apiKey: data.LLM_API_KEY,
      model: data.LLM_MODEL,
    },
    admin:
      data.ADMIN_EMAIL && data.ADMIN_PASSWORD
        ? {
            email: data.ADMIN_EMAIL.toLowerCase(),
            password: data.ADMIN_PASSWORD,
            name: data.ADMIN_NAME,
          }
        : undefined,
  };
}
