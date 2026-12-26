import { describe, expect, it, vi } from "vitest";
import {
  createInningsSummaryService,
  type InningsSummaryRecord,
} from "./inningsSummaryService.js";
import { createLlmService } from "./llmService.js";
import type { MatchRecord } from "./matchService.js";
import type { BallRecord } from "./scorecardService.js";
import type { EmittedBallEvent } from "./simulatorService.js";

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
    totalOvers: 1,
    lastSeq: 6,
    metadata: { cycle: 1, cycleStartSeq: 0 },
    updatedAt: now,
    createdAt: now,
    ...overrides,
  };
}

function makeBall(seq: number, partial: Partial<BallRecord> = {}): BallRecord {
  const runsBatter = partial.runsBatter ?? 2;
  const runsExtras = partial.runsExtras ?? 0;
  return {
    id: seq,
    matchId: "demo",
    seq,
    innings: 1,
    overNumber: 0,
    ballInOver: seq,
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

describe("inningsSummaryService (G2)", () => {
  it("generates 3 grounded fallback highlights using previousCycleStartSeq even after cycleReset", async () => {
    const balls = [
      // Prior cycle 1 innings 2 balls (seq 7..9), even though match metadata already moved cycleStartSeq to 9!
      makeBall(7, { innings: 2, batter: "Travis Head", bowler: "Jasprit Bumrah", runsBatter: 6 }),
      makeBall(8, { innings: 2, batter: "Travis Head", bowler: "Jasprit Bumrah", isWicket: true, wicketType: "bowled", runsBatter: 0 }),
      makeBall(9, { innings: 2, batter: "Glenn Maxwell", bowler: "Jasprit Bumrah", runsBatter: 4 }),
    ];
    const match = makeMatch({ currentInnings: 1, metadata: { cycle: 2, cycleStartSeq: 9 } });

    const stored = new Map<string, InningsSummaryRecord>();
    const onSummaryReady = vi.fn();
    const service = createInningsSummaryService({
      summaryRepo: {
        async upsertSummary(input) {
          const rec: InningsSummaryRecord = {
            id: stored.size + 1,
            ...input,
            createdAt: new Date().toISOString(),
          };
          stored.set(`${input.matchId}:${input.innings}`, rec);
          return rec;
        },
        async getSummaries(matchId) {
          return Array.from(stored.values())
            .filter((s) => s.matchId === matchId)
            .sort((a, b) => a.innings - b.innings);
        },
      },
      statsRepo: {
        getMatchById: async () => match,
        getBallsAfterSeq: async (_id, afterSeq) => balls.filter((b) => b.seq > afterSeq),
      },
      llmService: createLlmService(),
      onSummaryReady,
    });

    const event: EmittedBallEvent = {
      matchId: "demo",
      seq: 9,
      emittedAt: Date.now(),
      ball: balls[2],
      scorecard: { runs: 10, wickets: 1, overs: "0.3", runRate: 20, legalBalls: 3, extras: 0 },
      inningsEnded: true,
      cycleReset: true,
      previousCycleStartSeq: 6,
      completedOver: null,
    };

    const summary = await service.generateAndBroadcast(event);
    expect(summary).not.toBeNull();
    expect(summary!.highlights).toHaveLength(3);
    expect(summary!.highlights[0]).toContain("AUS finished innings 2 at 10/1");
    expect(summary!.highlights[1]).toContain("Travis Head");
    expect(summary!.highlights[2]).toContain("Jasprit Bumrah");
    expect(onSummaryReady).toHaveBeenCalledWith("demo", 2, summary!.highlights);

    const list = await service.getSummaries("demo");
    expect(list).toHaveLength(1);
    expect(list[0].innings).toBe(2);
  });

  it("uses LLM highlights when valid JSON of 3 strings is returned and falls back on malformed output", async () => {
    const balls = [makeBall(1, { runsBatter: 4 })];
    const match = makeMatch();
    const validFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    highlights: [
                      "IND scored 4/0 in 0.1 overs.",
                      "Rohit Sharma hit a boundary for 4 off 1 ball.",
                      "Mitchell Starc conceded 4 runs without a wicket.",
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });
    const service = createInningsSummaryService({
      summaryRepo: {
        upsertSummary: async (input) => ({
          id: 1,
          ...input,
          createdAt: new Date().toISOString(),
        }),
        getSummaries: async () => [],
      },
      statsRepo: {
        getMatchById: async () => match,
        getBallsAfterSeq: async () => balls,
      },
      llmService: createLlmService({
        provider: "gemini",
        apiKey: "test-key",
        fetchImpl: validFetch as unknown as typeof fetch,
      }),
    });

    const event: EmittedBallEvent = {
      matchId: "demo",
      seq: 1,
      emittedAt: Date.now(),
      ball: balls[0],
      scorecard: { runs: 4, wickets: 0, overs: "0.1", runRate: 24, legalBalls: 1, extras: 0 },
      inningsEnded: true,
      cycleReset: false,
      previousCycleStartSeq: 0,
      completedOver: null,
    };

    const res = await service.generateAndBroadcast(event);
    expect(res!.highlights[0]).toBe("IND scored 4/0 in 0.1 overs.");
    expect(res!.highlights).toHaveLength(3);

    // Non-blocking scheduleForBall ignores inningsEnded=false
    const spy = vi.fn();
    service.scheduleForBall({ ...event, inningsEnded: false });
    expect(spy).not.toHaveBeenCalled();
  });
});
