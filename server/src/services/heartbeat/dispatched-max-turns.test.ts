import { describe, expect, it } from "vitest";
import { dispatchedMaxTurnsPerRun } from "./dispatched-max-turns.js";

describe("dispatchedMaxTurnsPerRun", () => {
  it("records the configured cap so a run row can be read without the agent row", () => {
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: 120 })).toBe(120);
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: 80 })).toBe(80);
  });

  it("reports no cap rather than a falsy cap when the harness will omit --max-turns", () => {
    // The local adapters treat 0 and a missing key the same way: no --max-turns flag at all.
    // Recording 0 would read as "capped at zero turns", which is a different and false claim.
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: 0 })).toBeNull();
    expect(dispatchedMaxTurnsPerRun({})).toBeNull();
    expect(dispatchedMaxTurnsPerRun(null)).toBeNull();
    expect(dispatchedMaxTurnsPerRun(undefined)).toBeNull();
  });

  it("refuses a value the harness cannot pass to --max-turns", () => {
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: "120" })).toBeNull();
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: -1 })).toBeNull();
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: Number.NaN })).toBeNull();
    expect(dispatchedMaxTurnsPerRun({ maxTurnsPerRun: Number.POSITIVE_INFINITY })).toBeNull();
  });
});
