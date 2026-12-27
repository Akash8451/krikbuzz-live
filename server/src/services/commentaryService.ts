import type pg from "pg";
import type { LlmService } from "./llmService.js";
import type { BallRecord } from "./scorecardService.js";
import type { EmittedBallEvent } from "./simulatorService.js";

export interface SingleBallCommentaryInput {
  seq: number;
  innings: 1 | 2;
  overNumber: number;
  ballInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  runsTotal: number;
  extraType: BallRecord["extraType"];
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string | null;
  bowler: string;
}

export interface CommentaryRepository {
  saveCommentary(matchId: string, seq: number, text: string): Promise<void>;
}

export function createPgCommentaryRepository(pool: pg.Pool): CommentaryRepository {
  return {
    async saveCommentary(matchId: string, seq: number, text: string): Promise<void> {
      await pool.query(
        `UPDATE balls
         SET commentary = $3
         WHERE match_id = $1 AND seq = $2`,
        [matchId, seq, text],
      );
    },
  };
}

export function buildBallCommentaryInput(ball: BallRecord): SingleBallCommentaryInput {
  // Strictly include ONLY fields from this single delivery (no match history or external stats).
  return {
    seq: ball.seq,
    innings: ball.innings,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
    isLegal: ball.isLegal,
    runsBatter: ball.runsBatter,
    runsExtras: ball.runsExtras,
    runsTotal: ball.runsTotal,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
  };
}

function sanitizeSingleLine(raw: string): string {
  const oneLine = raw
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  return oneLine.slice(0, 200);
}

export function generateFallbackCommentary(ball: SingleBallCommentaryInput): string {
  const deliveryTag = `${ball.overNumber}.${ball.ballInOver}`;
  if (ball.isWicket) {
    const how = ball.wicketType ? ` (${ball.wicketType})` : "";
    return `${deliveryTag}: WICKET! ${ball.bowler} dismisses ${ball.batter}${how}.`;
  }
  if (ball.extraType === "wide") {
    const plural = ball.runsExtras === 1 ? "run" : "runs";
    return `${deliveryTag}: Wide from ${ball.bowler} to ${ball.batter}, ${ball.runsExtras} extra ${plural}.`;
  }
  if (ball.extraType === "noball") {
    if (ball.runsBatter === 6) {
      return `${deliveryTag}: No-ball from ${ball.bowler}, and ${ball.batter} launches it for SIX (${ball.runsTotal} total)!`;
    }
    if (ball.runsBatter === 4) {
      return `${deliveryTag}: No-ball from ${ball.bowler}, ${ball.batter} drives it for FOUR (${ball.runsTotal} total)!`;
    }
    return `${deliveryTag}: No-ball from ${ball.bowler} to ${ball.batter}, ${ball.runsTotal} total runs added.`;
  }
  if (ball.extraType === "bye" || ball.extraType === "legbye") {
    const label = ball.extraType === "bye" ? "bye" : "leg-bye";
    const plural = ball.runsExtras === 1 ? label : `${label}s`;
    return `${deliveryTag}: ${ball.runsExtras} ${plural} off ${ball.bowler} to ${ball.batter}.`;
  }
  if (ball.runsBatter === 6) {
    return `${deliveryTag}: SIX! ${ball.batter} clears the rope off ${ball.bowler}.`;
  }
  if (ball.runsBatter === 4) {
    return `${deliveryTag}: FOUR! ${ball.batter} finds the boundary off ${ball.bowler}.`;
  }
  if (ball.runsBatter === 0) {
    return `${deliveryTag}: Dot ball — ${ball.bowler} keeps ${ball.batter} quiet.`;
  }
  const runLabel = ball.runsBatter === 1 ? "1 run" : `${ball.runsBatter} runs`;
  return `${deliveryTag}: ${ball.batter} works ${ball.bowler} for ${runLabel}.`;
}

export interface CommentaryServiceOptions {
  repo: CommentaryRepository;
  llmService: LlmService;
  onCommentaryReady?: (matchId: string, seq: number, text: string) => void;
  onError?: (err: unknown, matchId: string, seq: number) => void;
  timeoutMs?: number;
}

export function createCommentaryService(options: CommentaryServiceOptions) {
  const {
    repo,
    llmService,
    onCommentaryReady,
    onError = (err, matchId, seq) =>
      console.error(`[krikbuzz-commentary] failed for ${matchId} seq=${seq}:`, err),
    timeoutMs = 3500,
  } = options;

  async function generateCommentaryText(ball: BallRecord): Promise<string> {
    const ballInput = buildBallCommentaryInput(ball);
    if (!llmService.isConfigured()) {
      return generateFallbackCommentary(ballInput);
    }

    try {
      const generated = await llmService.generateText({
        systemPrompt: [
          "You are a concise live cricket commentator.",
          "Write EXACTLY ONE punchy sentence (max 22 words) describing ONLY the single ball JSON provided.",
          "Do NOT invent speed, shot location not implied by data, pitch conditions, crowd reaction, match score, or career stats.",
        ].join(" "),
        userPrompt: JSON.stringify(ballInput),
        temperature: 0.4,
        maxOutputTokens: 60,
        timeoutMs,
      });
      const cleaned = sanitizeSingleLine(generated);
      return cleaned.length > 0 ? cleaned : generateFallbackCommentary(ballInput);
    } catch (err) {
      console.warn(
        `[krikbuzz-commentary] LLM failed for seq=${ballInput.seq}; using ball-data fallback:`,
        err instanceof Error ? err.message : err,
      );
      return generateFallbackCommentary(ballInput);
    }
  }

  async function generateAndBroadcast(event: EmittedBallEvent): Promise<string> {
    const text = await generateCommentaryText(event.ball);
    await repo.saveCommentary(event.matchId, event.seq, text);
    onCommentaryReady?.(event.matchId, event.seq, text);
    return text;
  }

  function scheduleForBall(event: EmittedBallEvent): void {
    // Strictly fire-and-forget so LLM latency never blocks live ball broadcast.
    void generateAndBroadcast(event).catch((err) => {
      onError(err, event.matchId, event.seq);
    });
  }

  return {
    generateCommentaryText,
    generateAndBroadcast,
    scheduleForBall,
  };
}

export type CommentaryService = ReturnType<typeof createCommentaryService>;
