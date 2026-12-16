import { describe, expect, it } from "vitest";
import { sessionCodec } from "./index.js";
import { parseClaudeStreamJson, type ClaudeUsageBaseline } from "./parse.js";

const SESSION = "698fb3d4-e6de-489c-869c-64eb5b711690";
const MODEL = "claude-sonnet-5-5";

// Real numbers from two consecutive runs of one resumed session (CLI 2.1.347).
const FIRST = { inputTokens: 2681, cacheCreationInputTokens: 2228820, cacheReadInputTokens: 33925574, outputTokens: 127381, costUSD: 13.5865159 };
const SECOND = { inputTokens: 2693, cacheCreationInputTokens: 2310937, cacheReadInputTokens: 34323161, outputTokens: 129467, costUSD: 13.975626600000002 };
const SECOND_OWN = { input_tokens: 12, cache_creation_input_tokens: 82117, cache_read_input_tokens: 397587, output_tokens: 2086 };
const NO_CALL = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
const TRUE_SECOND = { inputTokens: 82129, cachedInputTokens: 397587, outputTokens: 2086 };

function stream(total: typeof FIRST, own: typeof SECOND_OWN) {
  return [
    { type: "system", subtype: "init", session_id: SESSION, model: MODEL },
    { type: "assistant", session_id: SESSION, message: { id: "m1", content: [], usage: own } },
    { type: "result", subtype: "success", session_id: SESSION, num_turns: 6, duration_api_ms: 1, result: "ok",
      total_cost_usd: total.costUSD, usage: own, modelUsage: { [MODEL]: total } },
  ].map((event) => JSON.stringify(event)).join("\n");
}

function baselineAfterFirst(): ClaudeUsageBaseline {
  const first = parseClaudeStreamJson(stream(FIRST, { ...SECOND_OWN }));
  return first.usageBaseline!;
}

describe("resumed session accounting", () => {
  it("records only this run's tokens and cost, not the session total", () => {
    const parsed = parseClaudeStreamJson(stream(SECOND, SECOND_OWN), {
      resume: { sessionId: SESSION, baseline: baselineAfterFirst() },
    });
    expect(parsed.usage).toEqual(TRUE_SECOND);
    expect(parsed.costUsd).toBeCloseTo(0.3891107, 6);
    expect(parsed.usageByModel).toEqual([{ model: MODEL, usage: TRUE_SECOND, costUsd: parsed.costUsd }]);
    expect(parsed.usageBaseline?.models[MODEL]?.cachedInputTokens).toBe(34323161);
  });

  it("records zero for a run that made no API call, and keeps the baseline", () => {
    const baseline = parseClaudeStreamJson(stream(SECOND, SECOND_OWN)).usageBaseline!;
    const parsed = parseClaudeStreamJson(stream(SECOND, NO_CALL), { resume: { sessionId: SESSION, baseline } });
    expect(parsed.usage).toEqual({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 });
    expect(parsed.costUsd).toBe(0);
    expect(parsed.usageByModel).toBeUndefined();
    expect(parsed.usageBaseline).toEqual(baseline);
  });

  it("uses the run's own counts and an unknown cost when there is no baseline", () => {
    const parsed = parseClaudeStreamJson(stream(SECOND, SECOND_OWN), { resume: { sessionId: SESSION, baseline: null } });
    expect(parsed.usage).toEqual(TRUE_SECOND);
    expect(parsed.costUsd).toBeNull();
    expect(parsed.usageByModel).toBeUndefined();
    expect(parsed.usageBaseline?.costUsd).toBe(SECOND.costUSD);
  });

  it("ignores a baseline from another session", () => {
    const parsed = parseClaudeStreamJson(stream(SECOND, SECOND_OWN), {
      resume: { sessionId: SESSION, baseline: { ...baselineAfterFirst(), sessionId: "other" } },
    });
    expect(parsed.costUsd).toBeNull();
    expect(parsed.usage).toEqual(TRUE_SECOND);
  });

  it("takes the CLI totals as per-run when the CLI did not restore the session counter", () => {
    const own = { inputTokens: 12, cacheCreationInputTokens: 82117, cacheReadInputTokens: 397587, outputTokens: 2086, costUSD: 0.4 };
    for (const baseline of [baselineAfterFirst(), null]) {
      const parsed = parseClaudeStreamJson(stream(own, SECOND_OWN), { resume: { sessionId: SESSION, baseline } });
      expect(parsed.usage).toEqual(TRUE_SECOND);
      expect(parsed.costUsd).toBe(0.4);
    }
  });

  it("leaves a fresh run as the CLI reported it", () => {
    const parsed = parseClaudeStreamJson(stream(SECOND, SECOND_OWN));
    expect(parsed.usage).toEqual({ inputTokens: 2313630, cachedInputTokens: 34323161, outputTokens: 129467 });
    expect(parsed.costUsd).toBe(SECOND.costUSD);
  });

  it("carries the baseline through the session codec", () => {
    const usageBaseline = baselineAfterFirst();
    const stored = sessionCodec.serialize({ sessionId: SESSION, usageBaseline });
    expect(sessionCodec.deserialize(stored)?.usageBaseline).toEqual(usageBaseline);
  });
});
