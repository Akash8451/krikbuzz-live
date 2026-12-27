import type pg from "pg";
import { z } from "zod";
import {
  mapMatchRow,
  MatchError,
  type MatchRecord,
  type MatchRow,
} from "./matchService.js";

export const predictionBucketSchema = z.enum(["0-5", "6-10", "11+"]);
export type PredictionBucket = z.infer<typeof predictionBucketSchema>;

export const createPredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0, "over must be a non-negative integer"),
  bucket: predictionBucketSchema,
});

export type CreatePredictionInput = z.infer<typeof createPredictionSchema>;

export interface PredictionRecord {
  id: number;
  matchId: string;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  pointsAwarded: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  scoredPredictions: number;
  exactHits: number;
}

export interface CompletedOverInfo {
  matchId: string;
  innings: 1 | 2;
  overNumber: number;
  actualRuns: number;
  cycleReset: boolean;
}

export interface OverScoreResult {
  scoredCount: number;
  actualBucket: PredictionBucket;
  leaderboard: LeaderboardEntry[];
  cycleCleared: boolean;
}

const BUCKET_INDEX: Record<PredictionBucket, number> = {
  "0-5": 0,
  "6-10": 1,
  "11+": 2,
};

export function classifyRunsBucket(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function scorePrediction(
  predicted: PredictionBucket,
  actualRuns: number,
): { actualBucket: PredictionBucket; points: 0 | 3 | 10 } {
  const actualBucket = classifyRunsBucket(actualRuns);
  const distance = Math.abs(BUCKET_INDEX[predicted] - BUCKET_INDEX[actualBucket]);
  const points: 0 | 3 | 10 = distance === 0 ? 10 : distance === 1 ? 3 : 0;
  return { actualBucket, points };
}

export function isOverLocked(
  match: Pick<MatchRecord, "currentInnings" | "currentOver" | "currentBall">,
  targetInnings: 1 | 2,
  targetOver: number,
  targetOverHasBall: boolean,
): boolean {
  if (targetInnings < match.currentInnings) return true;
  if (targetInnings > match.currentInnings) return false;
  if (targetOver < match.currentOver) return true;
  if (targetOver > match.currentOver) return false;
  return match.currentBall > 0 || targetOverHasBall;
}

function isUniqueViolation(err: unknown): boolean {
  if (err instanceof MatchError && err.code === "DUPLICATE_PREDICTION") return true;
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

export interface PredictionRow {
  id: string | number;
  match_id: string;
  user_id: string;
  innings: number;
  over_number: number;
  bucket: PredictionBucket;
  actual_runs: number | null;
  points_awarded: number | null;
  scored_at: Date | string | null;
  created_at: Date | string;
}

export function mapPredictionRow(row: PredictionRow): PredictionRecord {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    userId: row.user_id,
    innings: row.innings === 2 ? 2 : 1,
    over: Number(row.over_number),
    bucket: row.bucket,
    actualRuns: row.actual_runs === null ? null : Number(row.actual_runs),
    pointsAwarded: row.points_awarded === null ? null : Number(row.points_awarded),
    scoredAt:
      row.scored_at === null
        ? null
        : row.scored_at instanceof Date
          ? row.scored_at.toISOString()
          : String(row.scored_at),
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

interface LeaderboardRow {
  user_id: string;
  name: string;
  points: number | string;
  scored_predictions: number | string;
  exact_hits: number | string;
}

function mapLeaderboardRows(rows: LeaderboardRow[]): LeaderboardEntry[] {
  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    scoredPredictions: Number(row.scored_predictions),
    exactHits: Number(row.exact_hits),
  }));
}

export interface PredictionTx {
  lockMatch(matchId: string): Promise<MatchRecord | null>;
  hasBallInOver(
    matchId: string,
    innings: 1 | 2,
    overNumber: number,
    afterSeq: number,
  ): Promise<boolean>;
  insertPrediction(input: {
    matchId: string;
    userId: string;
    innings: 1 | 2;
    over: number;
    bucket: PredictionBucket;
  }): Promise<PredictionRecord>;
  getUnscoredPredictionsForOver(
    matchId: string,
    innings: 1 | 2,
    overNumber: number,
  ): Promise<Array<Pick<PredictionRecord, "id" | "bucket">>>;
  markPredictionScored(input: {
    id: number;
    actualRuns: number;
    pointsAwarded: number;
  }): Promise<boolean>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
  deletePredictionsForMatch(matchId: string): Promise<number>;
}

export interface PredictionStore {
  withTransaction<T>(work: (tx: PredictionTx) => Promise<T>): Promise<T>;
  getMatchById(matchId: string): Promise<MatchRecord | null>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
}

export function buildPredictionTxFromClient(client: pg.PoolClient): PredictionTx {
  return {
    async lockMatch(matchId: string): Promise<MatchRecord | null> {
      const result = await client.query<MatchRow>(
        `SELECT id, title, team_a, team_b, status, current_innings, current_over,
                current_ball, total_overs, last_seq, metadata, updated_at, created_at
         FROM matches
         WHERE id = $1
         FOR UPDATE`,
        [matchId],
      );
      return result.rows[0] ? mapMatchRow(result.rows[0]) : null;
    },

    async hasBallInOver(
      matchId: string,
      innings: 1 | 2,
      overNumber: number,
      afterSeq: number,
    ): Promise<boolean> {
      const result = await client.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM balls
           WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND seq > $4
         ) AS exists`,
        [matchId, innings, overNumber, afterSeq],
      );
      return Boolean(result.rows[0]?.exists);
    },

    async insertPrediction(input): Promise<PredictionRecord> {
      try {
        const result = await client.query<PredictionRow>(
          `INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, match_id, user_id, innings, over_number, bucket,
                     actual_runs, points_awarded, scored_at, created_at`,
          [input.matchId, input.userId, input.innings, input.over, input.bucket],
        );
        return mapPredictionRow(result.rows[0]);
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new MatchError(
            409,
            "DUPLICATE_PREDICTION",
            "You have already submitted a prediction for this over",
          );
        }
        throw err;
      }
    },

    async getUnscoredPredictionsForOver(matchId, innings, overNumber) {
      const result = await client.query<Pick<PredictionRow, "id" | "bucket">>(
        `SELECT id, bucket
         FROM predictions
         WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND scored_at IS NULL`,
        [matchId, innings, overNumber],
      );
      return result.rows.map((row) => ({ id: Number(row.id), bucket: row.bucket }));
    },

    async markPredictionScored({ id, actualRuns, pointsAwarded }): Promise<boolean> {
      // Idempotency guard: WHERE scored_at IS NULL guarantees each prediction is scored at most once.
      const result = await client.query(
        `UPDATE predictions
         SET actual_runs = $2,
             points_awarded = $3,
             scored_at = NOW()
         WHERE id = $1 AND scored_at IS NULL`,
        [id, actualRuns, pointsAwarded],
      );
      return (result.rowCount ?? 0) > 0;
    },

    async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
      const result = await client.query<LeaderboardRow>(
        `SELECT u.id AS user_id,
                u.name,
                COALESCE(SUM(p.points_awarded), 0)::int AS points,
                COUNT(p.id)::int AS scored_predictions,
                COUNT(*) FILTER (WHERE p.points_awarded = 10)::int AS exact_hits
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.match_id = $1 AND p.points_awarded IS NOT NULL
         GROUP BY u.id, u.name
         ORDER BY points DESC, exact_hits DESC, u.name ASC, u.id ASC`,
        [matchId],
      );
      return mapLeaderboardRows(result.rows);
    },

    async deletePredictionsForMatch(matchId: string): Promise<number> {
      const result = await client.query(`DELETE FROM predictions WHERE match_id = $1`, [matchId]);
      return result.rowCount ?? 0;
    },
  };
}

export function createPgPredictionStore(pool: pg.Pool): PredictionStore {
  return {
    async withTransaction<T>(work: (tx: PredictionTx) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const value = await work(buildPredictionTxFromClient(client));
        await client.query("COMMIT");
        return value;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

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

    async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
      const result = await pool.query<LeaderboardRow>(
        `SELECT u.id AS user_id,
                u.name,
                COALESCE(SUM(p.points_awarded), 0)::int AS points,
                COUNT(p.id)::int AS scored_predictions,
                COUNT(*) FILTER (WHERE p.points_awarded = 10)::int AS exact_hits
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.match_id = $1 AND p.points_awarded IS NOT NULL
         GROUP BY u.id, u.name
         ORDER BY points DESC, exact_hits DESC, u.name ASC, u.id ASC`,
        [matchId],
      );
      return mapLeaderboardRows(result.rows);
    },
  };
}

export async function scoreCompletedOverInTx(
  tx: PredictionTx,
  info: CompletedOverInfo,
): Promise<OverScoreResult> {
  const actualBucket = classifyRunsBucket(info.actualRuns);
  const unscored = await tx.getUnscoredPredictionsForOver(
    info.matchId,
    info.innings,
    info.overNumber,
  );

  let scoredCount = 0;
  for (const pred of unscored) {
    const { points } = scorePrediction(pred.bucket, info.actualRuns);
    const updated = await tx.markPredictionScored({
      id: pred.id,
      actualRuns: info.actualRuns,
      pointsAwarded: points,
    });
    if (updated) scoredCount += 1;
  }

  const leaderboard = scoredCount > 0 ? await tx.getLeaderboard(info.matchId) : [];

  let cycleCleared = false;
  if (info.cycleReset) {
    // Clear old-cycle rows inside the same transaction so the next demo loop accepts fresh predictions
    // without violating UNIQUE (match_id, user_id, innings, over_number).
    await tx.deletePredictionsForMatch(info.matchId);
    cycleCleared = true;
  }

  return { scoredCount, actualBucket, leaderboard, cycleCleared };
}

export function createPredictionService(store: PredictionStore) {
  async function submitPrediction(
    matchId: string,
    userId: string,
    rawInput: unknown,
  ): Promise<PredictionRecord> {
    const input = createPredictionSchema.parse(rawInput);

    return store.withTransaction(async (tx) => {
      // Lock match row identically to simulator emitNextBall so over-start lock cannot race with ball 1.
      const match = await tx.lockMatch(matchId);
      if (!match) {
        throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
      }

      if (input.over >= match.totalOvers) {
        throw new MatchError(
          400,
          "INVALID_OVER",
          `Over must be between 0 and ${match.totalOvers - 1}`,
        );
      }

      const cycleStartSeq =
        typeof match.metadata.cycleStartSeq === "number" ? match.metadata.cycleStartSeq : 0;
      const targetHasBall =
        input.innings === match.currentInnings && input.over === match.currentOver
          ? await tx.hasBallInOver(match.id, input.innings, input.over, cycleStartSeq)
          : false;

      if (isOverLocked(match, input.innings, input.over, targetHasBall)) {
        throw new MatchError(
          409,
          "OVER_LOCKED",
          `Over ${input.over} of innings ${input.innings} has already started or completed`,
        );
      }

      return tx.insertPrediction({
        matchId: match.id,
        userId,
        innings: input.innings,
        over: input.over,
        bucket: input.bucket,
      });
    });
  }

  async function scoreOver(info: CompletedOverInfo): Promise<OverScoreResult> {
    return store.withTransaction((tx) => scoreCompletedOverInTx(tx, info));
  }

  async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const match = await store.getMatchById(matchId);
    if (!match) {
      throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
    }
    return store.getLeaderboard(matchId);
  }

  return {
    submitPrediction,
    scoreOver,
    scoreCompletedOverInTx,
    getLeaderboard,
  };
}

export type PredictionService = ReturnType<typeof createPredictionService>;
