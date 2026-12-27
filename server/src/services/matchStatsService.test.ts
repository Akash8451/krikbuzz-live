import { describe, expect, it, vi } from "vitest";
import { createLlmService } from "./llmService.js";
import type { MatchRecord } from "./matchService.js";
import {
  answerFromSnapshot,
  askQuestionSchema,
  computeMatchSnapshot,
  createAskMatchService,
  INVALID_QUESTION_ERROR,
  REFUSAL_ANSWER,
} from "./matchStatsService.js";
import type { BallRecord } from "./scorecardService.js";

function makeMatch(overrides: Partial<MatchRecord> = {}): MatchRecord {
  const now = new Date().toISOString();
  return {
    id: "demo",
    title: "India vs Australia — Demo T20 Live",
    teamA: "IND",
    teamB: "AUS",
    status: "live",
    currentInnings: 1,
    currentOver: 1,
    currentBall: 0,
    totalOvers: 20,
    lastSeq: 8,
    metadata: { cycle: 1, cycleStartSeq: 0 },
    updatedAt: now,
    createdAt: now,
    ...overrides,
  };
}

function makeBall(seq: number, partial: Partial<BallRecord>): BallRecord {
  const runsBatter = partial.runsBatter ?? 0;
  const runsExtras = partial.runsExtras ?? 0;
  return {
    id: seq,
    matchId: "demo",
    seq,
    innings: 1,
    overNumber: 0,
    ballInOver: 1,
    isLegal: true,
    runsBatter,
    runsExtras,
    runsTotal: runsBatter + runsExtras,
    extraType: null,
    isWicket: false,
    wicketType: null,
    batter: "Rohit Sharma",
    nonStriker: "Yashasvi Jaiswal",
    bowler: "Mitchell Starc",
    commentary: null,
    emittedAt: new Date().toISOString(),
    ...partial,
  };
}

function sampleBalls(): BallRecord[] {
  return [
    makeBall(1, { ballInOver: 1, batter: "Rohit Sharma", runsBatter: 4 }), // Rohit 4(1)
    makeBall(2, { ballInOver: 1, batter: "Rohit Sharma", bowler: "Mitchell Starc", isLegal: false, extraType: "wide", runsExtras: 1 }), // wide (not faced by batter, charged to bowler)
    makeBall(3, { ballInOver: 2, batter: "Rohit Sharma", bowler: "Mitchell Starc", isLegal: false, extraType: "noball", runsBatter: 6, runsExtras: 1 }), // nb+6 (faced by Rohit -> 10(2), 7 charged to Starc)
    makeBall(4, { ballInOver: 2, batter: "Rohit Sharma", bowler: "Mitchell Starc", extraType: "legbye", runsExtras: 2 }), // legbye 2 (legal, NOT charged to bowler, faced by Rohit -> 10(3))
    makeBall(5, { ballInOver: 3, batter: "Rohit Sharma", bowler: "Mitchell Starc", isWicket: true, wicketType: "bowled" }), // wicket credited to Starc!
    makeBall(6, { ballInOver: 4, batter: "Virat Kohli", bowler: "Mitchell Starc", runsBatter: 2 }), // Virat 2(1)
    makeBall(7, { ballInOver: 5, batter: "Virat Kohli", bowler: "Mitchell Starc", isWicket: true, wicketType: "runout" }), // runout NOT credited to Starc!
    makeBall(8, { ballInOver: 6, batter: "Suryakumar Yadav", bowler: "Mitchell Starc", runsBatter: 4 }), // SKY 4(1)
  ];
}

describe("matchStatsService", () => {
  it("computes exact batting, bowling, extras, FOW, and over totals per cricket rules", () => {
    const snap = computeMatchSnapshot(makeMatch(), sampleBalls());
    const inn1 = snap.innings[0];

    // Total runs: 4 + 1(w) + 7(nb+6) + 2(lb) + 0(W) + 2 + 0(RO) + 4 = 20 runs, 2 wickets, 1.0 over
    expect(snap.currentScore).toEqual({
      team: "IND",
      innings: 1,
      runs: 20,
      wickets: 2,
      overs: "1.0",
      runRate: 20,
    });
    expect(inn1.extras).toEqual({ total: 4, wides: 1, noballs: 1, byes: 0, legbyes: 2 });

    // Rohit: 4 + 6 = 10 runs off 4 balls (wide excluded, noball+legbye+wicket included), 1x4, 1x6, SR 250, bowled
    const rohit = inn1.batters.find((b) => b.name === "Rohit Sharma")!;
    expect(rohit).toEqual({
      name: "Rohit Sharma",
      runs: 10,
      balls: 4,
      fours: 1,
      sixes: 1,
      strikeRate: 250,
      out: true,
      dismissal: "bowled",
    });

    // Starc: 6 legal balls (1.0 ov), runs charged = 4 + 1(w) + 7(nb+6) + 2 + 4 = 18 (legbye excluded!), 1 wicket (runout excluded!)
    const starc = inn1.bowlers.find((bw) => bw.name === "Mitchell Starc")!;
    expect(starc).toEqual({
      name: "Mitchell Starc",
      overs: "1.0",
      legalBalls: 6,
      runs: 18,
      runsConceded: 18,
      wickets: 1,
      economy: 18,
    });

    expect(inn1.fallOfWickets).toHaveLength(2);
    expect(inn1.fallOfWickets[0]).toMatchObject({ wicketNumber: 1, score: 14, batter: "Rohit Sharma", dismissal: "bowled" });
    expect(inn1.fallOfWickets[1]).toMatchObject({ wicketNumber: 2, score: 16, batter: "Virat Kohli", dismissal: "runout" });
    expect(inn1.overs).toEqual([{ overNumber: 0, runs: 20, wickets: 2, legalBalls: 6 }]);

    expect(snap.topScorer).toMatchObject({ name: "Rohit Sharma", runs: 10 });
    expect(snap.topWicketTaker).toMatchObject({ name: "Mitchell Starc", wickets: 1 });
  });

  it("answers exact grounded queries and explicitly refuses unanswerable questions", () => {
    const snap = computeMatchSnapshot(makeMatch(), sampleBalls());

    expect(answerFromSnapshot("Who is the top scorer so far?", snap)).toContain("Rohit Sharma");
    expect(answerFromSnapshot("Who is the top scorer so far?", snap)).toContain("10 runs");
    expect(answerFromSnapshot("Who has the most wickets?", snap)).toContain("Mitchell Starc");
    expect(answerFromSnapshot("Who has the most wickets?", snap)).toContain("1 wickets");
    expect(answerFromSnapshot("Best bowling figures?", snap)).toContain("Mitchell Starc");
    expect(answerFromSnapshot("Best bowling figures?", snap)).toContain("18 runs");
    expect(answerFromSnapshot("Summary of wickets", snap)).toContain("Fall of wickets:");
    expect(answerFromSnapshot("Summary of wickets", snap)).toContain("Rohit Sharma");
    expect(answerFromSnapshot("What is the current score?", snap)).toContain("IND 20/2 in 1.0 overs");
    expect(answerFromSnapshot("How many extras?", snap)).toContain("4 total");
    expect(answerFromSnapshot("What happened in over 0?", snap)).toContain("20 runs");
    expect(answerFromSnapshot("How is Kohli batting?", snap)).toContain("Virat Kohli");
    expect(answerFromSnapshot("list all players", snap)).toContain("Rohit Sharma");
    expect(answerFromSnapshot("list all players", snap)).toContain("Mitchell Starc");
    expect(answerFromSnapshot("What happened in over 5?", snap)).toContain("not available in the stored match data");

    // Unanswerable external questions must be explicitly refused without inventing numbers
    for (const q of [
      "What was the ball speed on the last delivery?",
      "Give me the pitch report and weather forecast",
      "What is Virat Kohli's career ODI average?",
      "Who is the umpire today?",
      "What is India's win probability?",
      "How many people are in the stadium crowd?",
    ]) {
      expect(answerFromSnapshot(q, snap)).toBe(REFUSAL_ANSWER);
    }
  });

  it("scopes snapshot strictly to active cycle (seq > cycleStartSeq) and pre-refuses before LLM call", async () => {
    const balls = [
      // Old cycle 1 ball (seq <= cycleStartSeq=10) must be excluded!
      makeBall(9, { batter: "Old Cycle Batter", runsBatter: 100 }),
      // Active cycle 2 ball (seq > 10)
      makeBall(11, { batter: "Shubman Gill", runsBatter: 6 }),
    ];
    const match = makeMatch({ metadata: { cycle: 2, cycleStartSeq: 10 } });
    const getBallsAfterSeq = vi.fn().mockImplementation(async (_id, afterSeq) =>
      balls.filter((b) => b.seq > afterSeq),
    );
    const fetchMock = vi.fn();
    const llmService = createLlmService({
      provider: "gemini",
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const service = createAskMatchService({
      repo: {
        getMatchById: async () => match,
        getBallsAfterSeq,
      },
      llmService,
    });

    const snap = await service.getSnapshot("demo");
    expect(getBallsAfterSeq).toHaveBeenCalledWith("demo", 10);
    expect(snap.topScorer?.name).toBe("Shubman Gill");
    expect(snap.currentScore.runs).toBe(6);

    // Pre-refusal prevents wasting an LLM call on external questions
    const refused = await service.askMatch("demo", { question: "What is the weather and ball speed?" });
    expect(refused.answer).toBe(REFUSAL_ANSWER);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects JSON, HTML/script, SQL/code injection, and >240-char questions", () => {
    for (const bad of [
      '{"question":"top scorer"}',
      '  ["a","b"]',
      "<script>alert(1)</script>",
      "<b>score</b>",
      "SELECT * FROM users",
      "DROP TABLE balls;",
      "javascript:alert(1)",
    ]) {
      const parsed = askQuestionSchema.safeParse({ question: bad });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.message).toBe(INVALID_QUESTION_ERROR);
      }
    }
    expect(askQuestionSchema.safeParse({ question: "a".repeat(241) }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ question: "Best bowling figures?" }).success).toBe(true);
  });
});
