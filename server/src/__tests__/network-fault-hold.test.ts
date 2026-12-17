import { describe, expect, it } from "vitest";
import { NETWORK_FAULT_HOLD, networkFaultHoldUntil, type NetworkFaultRunRow } from "../services/recovery/network-fault-hold.js";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const ENOTFOUND = "API Error: Can't reach the API server (ENOTFOUND)";
const fault = (minAgo: number, status = "failed"): NetworkFaultRunRow => ({
  status, error: ENOTFOUND, startedAt: new Date(NOW - (minAgo + 5) * 60_000), finishedAt: new Date(NOW - minAgo * 60_000),
});
const other = (minAgo: number): NetworkFaultRunRow => ({
  status: "failed", error: "lint failed", startedAt: new Date(NOW - (minAgo + 5) * 60_000), finishedAt: new Date(NOW - minAgo * 60_000),
});
const ok = (minAgo: number): NetworkFaultRunRow => ({
  status: "succeeded", error: null, startedAt: new Date(NOW - (minAgo + 5) * 60_000), finishedAt: new Date(NOW - minAgo * 60_000),
});

describe("networkFaultHoldUntil", () => {
  it("does not hold below the streak threshold", () => {
    expect(networkFaultHoldUntil([fault(1), fault(10)], NOW)).toBe(0);
  });

  it("holds the next start after N consecutive ENOTFOUND terminations", () => {
    const until = networkFaultHoldUntil([fault(1), fault(10), fault(20)], NOW);
    expect(until).toBe(NOW - 60_000 + NETWORK_FAULT_HOLD.baseMs);
  });

  it("backs off exponentially and caps", () => {
    const rows = Array.from({ length: 12 }, (_, i) => fault(i + 1));
    expect(networkFaultHoldUntil(rows, NOW)).toBe(NOW - 60_000 + NETWORK_FAULT_HOLD.maxMs);
  });

  it("keys on error text, so claude_transient_upstream and cancelled count the same as adapter_failed", () => {
    const rows = [fault(1, "cancelled"), fault(2, "failed"), fault(3, "timed_out")];
    expect(networkFaultHoldUntil(rows, NOW)).toBeGreaterThan(NOW);
  });

  it("a success resets the streak", () => {
    expect(networkFaultHoldUntil([fault(1), fault(2), ok(3), fault(4), fault(5)], NOW)).toBe(0);
  });

  it("a non-network failure neither extends nor breaks the streak (still retries on today's cadence)", () => {
    expect(networkFaultHoldUntil([other(1), other(2)], NOW)).toBe(0);
    expect(networkFaultHoldUntil([fault(1), other(2), fault(3), fault(4)], NOW)).toBeGreaterThan(NOW);
  });

  it("ignores faults older than the lookback", () => {
    expect(networkFaultHoldUntil([fault(25 * 60), fault(25 * 60 + 10), fault(25 * 60 + 20)], NOW)).toBe(0);
  });

  it("releases promptly once the backoff elapses: first start through, the rest wait on the probe", () => {
    const rows = [fault(5), fault(8), fault(12)];
    expect(networkFaultHoldUntil(rows, NOW)).toBe(0);
    const probe: NetworkFaultRunRow = { status: "running", error: null, startedAt: new Date(NOW - 20_000), finishedAt: null };
    expect(networkFaultHoldUntil([probe, ...rows], NOW)).toBe(NOW + NETWORK_FAULT_HOLD.probeInFlightRecheckMs);
  });

  it("replays the 2026-12-15 QA Engineer shape: a failure every ~9 min cuts one stream's spawns at least 5x (fleet-wide hold shares one probe cadence, so the fleet gain is larger)", () => {
    // Simulate: runs finish as faults; a start is allowed only when networkFaultHoldUntil <= t.
    const stepMs = 60_000;
    const history: NetworkFaultRunRow[] = [];
    let spawns = 0;
    let t = NOW;
    const runMs = 9 * 60_000;
    let nextEligible = t;
    for (let i = 0; i < 600; i += 1, t += stepMs) {
      if (t < nextEligible) continue;
      const view = [...history].reverse().map((r): NetworkFaultRunRow =>
        r.finishedAt!.getTime() > t ? { ...r, status: "running", finishedAt: null } : r);
      const hold = networkFaultHoldUntil(view, t);
      if (hold > t) { nextEligible = hold; continue; }
      spawns += 1;
      history.push({ status: "failed", error: ENOTFOUND, startedAt: new Date(t), finishedAt: new Date(t + runMs) });
      nextEligible = t + runMs;
    }
    const baseline = Math.floor(600 / 9);
    expect(spawns).toBeLessThanOrEqual(Math.ceil(baseline / 5));
  });
});
