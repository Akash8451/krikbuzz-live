import type pg from "pg";
import { z } from "zod";
import type { LlmService, ModerationCategory } from "./llmService.js";
import { MatchError, type MatchRecord, type MatchRow, mapMatchRow } from "./matchService.js";
import type { RateLimiter } from "./rateLimiter.js";

export const chatMessageSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Message text is required")
    .max(500, "Message must be at most 500 characters"),
});

export type ChatMessageInput = z.infer<typeof chatMessageSchema>;

export interface ChatMessage {
  id: number;
  userId: string;
  user: string;
  text: string;
  createdAt: string;
}

export class ChatError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: {
      retryAfterMs?: number;
      category?: ModerationCategory;
      reason?: string;
    },
  ) {
    super(message);
    this.name = "ChatError";
  }
}

export interface ChatRepository {
  getMatchById(matchId: string): Promise<MatchRecord | null>;
  insertMessage(input: {
    matchId: string;
    userId: string;
    text: string;
  }): Promise<ChatMessage>;
  getLatestMessages(matchId: string, limit: number): Promise<ChatMessage[]>;
}

interface ChatRow {
  id: string | number;
  user_id: string;
  user_name: string;
  text: string;
  created_at: Date | string;
}

function mapChatRow(row: ChatRow): ChatMessage {
  return {
    id: Number(row.id),
    userId: row.user_id,
    user: row.user_name,
    text: row.text,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export function createPgChatRepository(pool: pg.Pool): ChatRepository {
  return {
    async getMatchById(matchId: string): Promise<MatchRecord | null> {
      const result = await pool.query<MatchRow>(
        `SELECT id, title, team_a, team_b, status, current_innings, current_over,
                current_ball, total_overs, last_seq, metadata, updated_at, created_at
         FROM matches
         WHERE id = $1
         LIMIT 1`,
        [matchId],
      );
      return result.rows[0] ? mapMatchRow(result.rows[0]) : null;
    },

    async insertMessage(input): Promise<ChatMessage> {
      const result = await pool.query<ChatRow>(
        `WITH inserted AS (
           INSERT INTO chat_messages (match_id, user_id, text)
           VALUES ($1, $2, $3)
           RETURNING id, user_id, text, created_at
         )
         SELECT i.id, i.user_id, u.name AS user_name, i.text, i.created_at
         FROM inserted i
         JOIN users u ON u.id = i.user_id`,
        [input.matchId, input.userId, input.text],
      );
      return mapChatRow(result.rows[0]);
    },

    async getLatestMessages(matchId: string, limit: number): Promise<ChatMessage[]> {
      const result = await pool.query<ChatRow>(
        `SELECT id, user_id, user_name, text, created_at
         FROM (
           SELECT c.id, c.user_id, u.name AS user_name, c.text, c.created_at
           FROM chat_messages c
           JOIN users u ON u.id = c.user_id
           WHERE c.match_id = $1
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT $2
         ) recent
         ORDER BY created_at ASC, id ASC`,
        [matchId, limit],
      );
      return result.rows.map(mapChatRow);
    },
  };
}

export interface ChatServiceOptions {
  repo: ChatRepository;
  rateLimiter: RateLimiter;
  llmService: LlmService;
  onChatPosted?: (matchId: string, message: ChatMessage) => void;
  historyLimit?: number;
}

export function createChatService(options: ChatServiceOptions) {
  const { repo, rateLimiter, llmService, onChatPosted, historyLimit = 50 } = options;

  async function postMessage(
    matchId: string,
    userId: string,
    rawInput: unknown,
  ): Promise<ChatMessage> {
    const input = chatMessageSchema.parse(rawInput);

    const match = await repo.getMatchById(matchId);
    if (!match) {
      throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
    }

    // Check sliding-window rate limit BEFORE calling LLM moderation so spam never burns API quota.
    const limitResult = await rateLimiter.consume(userId);
    if (!limitResult.allowed) {
      throw new ChatError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded: max 5 messages per 10 seconds",
        { retryAfterMs: limitResult.retryAfterMs },
      );
    }

    // Synchronous moderation check before persistence or WebSocket broadcast.
    const moderation = await llmService.moderateMessage(input.text);
    if (!moderation.allowed) {
      throw new ChatError(
        422,
        "MODERATION_BLOCKED",
        moderation.reason || "Message blocked by moderation",
        { category: moderation.category, reason: moderation.reason },
      );
    }

    const message = await repo.insertMessage({
      matchId: match.id,
      userId,
      text: input.text,
    });
    onChatPosted?.(match.id, message);
    return message;
  }

  async function getMessages(matchId: string): Promise<ChatMessage[]> {
    const match = await repo.getMatchById(matchId);
    if (!match) {
      throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
    }
    return repo.getLatestMessages(matchId, historyLimit);
  }

  return {
    postMessage,
    getMessages,
  };
}

export type ChatService = ReturnType<typeof createChatService>;
