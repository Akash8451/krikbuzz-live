import { describe, expect, it, vi } from "vitest";
import {
  buildBallCommentaryInput,
  createCommentaryService,
  generateFallbackCommentary,
} from "./commentaryService.js";
import { createLlmService } from "./llmService.js";
import type { BallRecord } from "./scorecardService.js";
import type { EmittedBallEvent } from "./simulatorService.js";

function makeBallEvent(overrides: Partial<BallRecord> = {}): EmittedBallEvent {
  const ball: BallRecord = {
    id: 33,
    matchId: "demo",
    seq: 33,
    innings: 1,
    overNumber: 5,
    ballInOver: 2,
    isLegal: true,
    runsBatter: 4,
    runsExtras: 0,
    runsTotal: 4,
    extraType: null,
    isWicket: false,
    wicketType: null,
    batter: "Virat Kohli",
    nonStriker: "Rohit Sharma",
    bowler: "Mitchell Starc",
    commentary: null,
    emittedAt: new Date().toISOString(),
    ...overrides,
  };
  return {
    matchId: "demo",
    seq: ball.seq,
    emittedAt: Date.now(),
    ball,
    scorecard: { runs: 42, wickets: 1, overs: "5.2", runRate: 7.88, legalBalls: 32, extras: 2 },
    inningsEnded: false,
    cycleReset: false,
    previousCycleStartSeq: 0,
    completedOver: null,
  };
}

describe("commentaryService", () => {
  it("generates accurate deterministic fallback commentary from single ball JSON only", () => {
    const four = buildBallCommentaryInput(makeBallEvent().ball);
    expect(generateFallbackCommentary(four)).toContain("FOUR");
    expect(generateFallbackCommentary(four)).toContain("Virat Kohli");
    expect(generateFallbackCommentary(four)).toContain("Mitchell Starc");

    const wicket = buildBallCommentaryInput(
      makeBallEvent({ isWicket: true, wicketType: "bowled", runsBatter: 0, runsTotal: 0 }).ball,
    );
    expect(generateFallbackCommentary(wicket)).toContain("WICKET");
    expect(generateFallbackCommentary(wicket)).toContain("bowled");

    const noballSix = buildBallCommentaryInput(
      makeBallEvent({
        extraType: "noball",
        isLegal: false,
        runsBatter: 6,
        runsExtras: 1,
        runsTotal: 7,
      }).ball,
    );
    expect(generateFallbackCommentary(noballSix)).toContain("No-ball");
    expect(generateFallbackCommentary(noballSix)).toContain("SIX");
  });

  it("runs asynchronously without blocking caller, passes only single ball JSON to LLM, persists, and emits patch", async () => {
    let releaseLlm!: () => void;
    const llmGate = new Promise<void>((resolve) => {
      releaseLlm = resolve;
    });
    const fetchMock = vi.fn().mockImplementation(async () => {
      await llmGate;
      return {
        ok: true,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: "Crisp boundary from Kohli off Starc.\nExtra line stripped." }],
              },
            },
          ],
        }),
      };
    });

    const llmService = createLlmService({
      provider: "gemini",
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const saveCommentary = vi.fn().mockResolvedValue(undefined);
    const onCommentaryReady = vi.fn();

    const service = createCommentaryService({
      repo: { saveCommentary },
      llmService,
      onCommentaryReady,
    });

    const ev = makeBallEvent();
    const start = Date.now();
    // scheduleForBall MUST return synchronously without awaiting the stalled LLM call!
    service.scheduleForBall(ev);
    expect(Date.now() - start).toBeLessThan(50);
    expect(saveCommentary).not.toHaveBeenCalled();
    expect(onCommentaryReady).not.toHaveBeenCalled();

    // Release slow LLM and verify DB update + single-line WS broadcast + single-ball prompt
    releaseLlm();
    await new Promise((r) => setTimeout(r, 40));

    expect(saveCommentary).toHaveBeenCalledWith(
      "demo",
      33,
      "Crisp boundary from Kohli off Starc. Extra line stripped.",
    );
    expect(onCommentaryReady).toHaveBeenCalledWith(
      "demo",
      33,
      "Crisp boundary from Kohli off Starc. Extra line stripped.",
    );

    // Ensure LLM received ONLY the single ball JSON (never scorecard or history)
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as {
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    const promptPayload = JSON.parse(body.contents[0].parts[0].text) as Record<string, unknown>;
    expect(promptPayload.seq).toBe(33);
    expect("scorecard" in promptPayload).toBe(false);
    expect("balls" in promptPayload).toBe(false);
  });

  it("falls back cleanly when LLM errors or times out", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("timeout"));
    const llmService = createLlmService({
      provider: "gemini",
      apiKey: "test-key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const saveCommentary = vi.fn().mockResolvedValue(undefined);
    const onCommentaryReady = vi.fn();

    const service = createCommentaryService({
      repo: { saveCommentary },
      llmService,
      onCommentaryReady,
    });

    const text = await service.generateAndBroadcast(makeBallEvent({ runsBatter: 6, runsTotal: 6 }));
    expect(text).toContain("SIX");
    expect(saveCommentary).toHaveBeenCalledWith("demo", 33, text);
    expect(onCommentaryReady).toHaveBeenCalledWith("demo", 33, text);
  });
});
