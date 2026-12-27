import type pg from "pg";
import { z } from "zod";
import type { LlmService } from "./llmService.js";
import { MatchError, type MatchRecord } from "./matchService.js";
import {
  computeMatchSnapshot,
  type InningsStatsSnapshot,
  type MatchStatsRepository,
} from "./matchStatsService.js";
import type { EmittedBallEvent } from "./simulatorService.js";

export interface InningsSummaryRecord {
  id: number;
  matchId: string;
  innings: 1 | 2;
  highlights: [string, string, string];
  createdAt: string;
}

export interface InningsSummaryRepository {
  upsertSummary(input: {
    matchId: string;
    innings: 1 | 2;
    highlights: [string, string, string];
  }): Promise<InningsSummaryRecord>;
  getSummaries(matchId: string): Promise<InningsSummaryRecord[]>;
}

interface SummaryRow {
  id: string | number;
  match_id: string;
  innings: number;
  highlights: unknown;
  created_at: Date | string;
}

function normalizeHighlightsTuple(raw: unknown): [string, string, string] {
  const arr = Array.isArray(raw) ? raw.map((item) => String(item).trim()).filter(Boolean) : [];
  while (arr.length < 3) {
    arr.push("No additional highlight recorded in stored match data.");
  }
  return [arr[0], arr[1], arr[2]];
}

function mapSummaryRow(row: SummaryRow): InningsSummaryRecord {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    innings: row.innings === 2 ? 2 : 1,
    highlights: normalizeHighlightsTuple(row.highlights),
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export function createPgInningsSummaryRepository(pool: pg.Pool): InningsSummaryRepository {
  return {
    async upsertSummary(input): Promise<InningsSummaryRecord> {
      const result = await pool.query<SummaryRow>(
        `INSERT INTO innings_summaries (match_id, innings, highlights, created_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (match_id, innings)
         DO UPDATE SET highlights = EXCLUDED.highlights, created_at = NOW()
         RETURNING id, match_id, innings, highlights, created_at`,
        [input.matchId, input.innings, JSON.stringify(input.highlights)],
      );
      return mapSummaryRow(result.rows[0]);
    },

    async getSummaries(matchId: string): Promise<InningsSummaryRecord[]> {
      const result = await pool.query<SummaryRow>(
        `SELECT id, match_id, innings, highlights, created_at
         FROM innings_summaries
         WHERE match_id = $1
         ORDER BY innings ASC`,
        [matchId],
      );
      return result.rows.map(mapSummaryRow);
    },
  };
}

const highlightsJsonSchema = z.object({
  highlights: z.array(z.string().trim().min(1).max(240)).length(3),
});

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

export function buildFallbackHighlights(stats: InningsStatsSnapshot): [string, string, string] {
  const h1 = `${stats.battingTeam} finished innings ${stats.innings} at ${stats.score.runs}/${stats.score.wickets} in ${stats.score.overs} overs (RR ${stats.score.runRate}, extras ${stats.extras.total}).`;

  const topBatter = stats.batters[0];
  const h2 = topBatter
    ? `Top scorer: ${topBatter.name} scored ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes, SR ${topBatter.strikeRate}).`
    : `No batter statistics were recorded for innings ${stats.innings}.`;

  const leadingBowler = stats.bowlers.find((bw) => bw.wickets > 0);
  const highestOver = [...stats.overs].sort((a, b) => b.runs - a.runs || a.overNumber - b.overNumber)[0];

  const h3 = leadingBowler
    ? `Leading bowler: ${leadingBowler.name} took ${leadingBowler.wickets}/${leadingBowler.runs} in ${leadingBowler.overs} overs (economy ${leadingBowler.economy}).`
    : highestOver
      ? `Highest-scoring over: over ${highestOver.overNumber} yielded ${highestOver.runs} runs (${highestOver.wickets} wickets).`
      : `No wickets fell during innings ${stats.innings}.`;

  return [h1, h2, h3];
}

export interface InningsSummaryServiceOptions {
  summaryRepo: InningsSummaryRepository;
  statsRepo: MatchStatsRepository;
  llmService: LlmService;
  onSummaryReady?: (matchId: string, innings: 1 | 2, highlights: [string, string, string]) => void;
  onError?: (err: unknown, matchId: string, innings: 1 | 2) => void;
  timeoutMs?: number;
}

export function createInningsSummaryService(options: InningsSummaryServiceOptions) {
  const {
    summaryRepo,
    statsRepo,
    llmService,
    onSummaryReady,
    onError = (err, matchId, innings) =>
      console.error(`[krikbuzz-summary] failed for ${matchId} inn=${innings}:`, err),
    timeoutMs = 5000,
  } = options;

  async function generateHighlights(stats: InningsStatsSnapshot): Promise<[string, string, string]> {
    if (!llmService.isConfigured()) {
      return buildFallbackHighlights(stats);
    }

    try {
      const raw = await llmService.generateText({
        systemPrompt: [
          "You summarize a completed cricket innings using ONLY the verified JSON inside <innings_data>.",
          "Return strictly JSON: {\"highlights\": [\"...\", \"...\", \"...\"]} with EXACTLY 3 concise highlight sentences.",
          "Never invent speed, weather, pitch conditions, crowd details, or career records.",
        ].join(" "),
        userPrompt: `<innings_data>${JSON.stringify(stats)}</innings_data>`,
        temperature: 0.2,
        maxOutputTokens: 240,
        timeoutMs,
        jsonMode: true,
      });
      const parsed = highlightsJsonSchema.safeParse(JSON.parse(extractJsonObject(raw)));
      if (!parsed.success) {
        return buildFallbackHighlights(stats);
      }
      return [
        parsed.data.highlights[0],
        parsed.data.highlights[1],
        parsed.data.highlights[2],
      ];
    } catch (err) {
      console.warn(
        `[krikbuzz-summary] LLM failed for inn=${stats.innings}; using stats fallback:`,
        err instanceof Error ? err.message : err,
      );
      return buildFallbackHighlights(stats);
    }
  }

  async function generateAndBroadcast(event: EmittedBallEvent): Promise<InningsSummaryRecord | null> {
    const match = await statsRepo.getMatchById(event.matchId);
    if (!match) return null;

    // Use previousCycleStartSeq so cycleReset on innings 2 still reads the just-completed cycle's deliveries!
    const allCycleBalls = await statsRepo.getBallsAfterSeq(
      event.matchId,
      event.previousCycleStartSeq,
    );
    const completedInnings = event.ball.innings;
    const inningsBalls = allCycleBalls.filter(
      (b) => b.innings === completedInnings && b.seq <= event.seq,
    );
    const syntheticMatch: MatchRecord = {
      ...match,
      currentInnings: completedInnings,
    };
    const snapshot = computeMatchSnapshot(syntheticMatch, inningsBalls);
    const inningsStats = snapshot.innings.find((i) => i.innings === completedInnings);
    if (!inningsStats) return null;

    const highlights = await generateHighlights(inningsStats);
    const saved = await summaryRepo.upsertSummary({
      matchId: event.matchId,
      innings: completedInnings,
      highlights,
    });
    onSummaryReady?.(event.matchId, completedInnings, saved.highlights);
    return saved;
  }

  function scheduleForBall(event: EmittedBallEvent): void {
    if (!event.inningsEnded) return;
    // Fire-and-forget so summary generation never delays the live ball feed.
    void generateAndBroadcast(event).catch((err) => {
      onError(err, event.matchId, event.ball.innings);
    });
  }

  async function getSummaries(matchId: string): Promise<InningsSummaryRecord[]> {
    const match = await statsRepo.getMatchById(matchId);
    if (!match) {
      throw new MatchError(404, "MATCH_NOT_FOUND", `Match '${matchId}' not found`);
    }
    return summaryRepo.getSummaries(matchId);
  }

  return {
    generateAndBroadcast,
    scheduleForBall,
    getSummaries,
  };
}

export type InningsSummaryService = ReturnType<typeof createInningsSummaryService>;
