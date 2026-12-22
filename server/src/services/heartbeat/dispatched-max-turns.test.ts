import { describe, expect, it } from "vitest";
import { adapterDispatchRecord, dispatchedMaxTurnsPerRun } from "./dispatched-max-turns.js";

describe("dispatchedMaxTurnsPerRun", () => {
  it("resolves the configured cap", () => {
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

describe("adapterDispatchRecord", () => {
  it("records the cap that will kill the run", () => {
    expect(adapterDispatchRecord("claude_local", { maxTurnsPerRun: 120 }))
      .toEqual({ adapterType: "claude_local", maxTurnsPerRun: 120 });
  });

  it("leaves an uncapped dispatch record byte-identical to one written before the cap was recorded", () => {
    // task-retry and the chat failed-run retry both gate on this object being nothing but a
    // dispatch record, and a run with no cap must stay comparable to every row already stored.
    expect(adapterDispatchRecord("paperclip_runner", {}))
      .toEqual({ adapterType: "paperclip_runner" });
    expect(Object.keys(adapterDispatchRecord("paperclip_runner", { maxTurnsPerRun: 0 })))
      .toEqual(["adapterType"]);
    expect(JSON.stringify({ adapterDispatch: adapterDispatchRecord("paperclip_runner", null) }))
      .toBe(JSON.stringify({ adapterDispatch: { adapterType: "paperclip_runner" } }));
  });
});
