import { describe, expect, it } from "vitest";
import { isNetworkFaultText, NETWORK_FAULT_HOLD, networkFaultHoldUntil, type NetworkFaultRunRow } from "../services/recovery/network-fault-hold.js";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const ENOTFOUND = "API Error: Can't reach the API server (ENOTFOUND)";
// LAC-10516: the exact string on all 1165 terminations of the 2026-12-18..19 window.
const ECONNREFUSED =
  "Claude run failed: subtype=success: API Error: Connection refused \u2014 a firewall or proxy may be blocking it (ECONNREFUSED)";
// LAC-10516: git's wording for the same outage. Preparing a managed worktree clones over https,
// so these carry no errno at all. 75 + 2 rows over 30 days, clustered on 2026-12-15..16.
const GIT_UNRESOLVED =
  'Failed to prepare managed worktree for "https://github.com/lacymorrow/toh-new": fatal: unable to access: Could not resolve host: github.com';
const GIT_REFUSED =
  'Failed to prepare managed worktree: fatal: unable to access: Couldn\'t connect to server';
const fault = (minAgo: number, status = "failed", error = ENOTFOUND): NetworkFaultRunRow => ({
  status, error, startedAt: new Date(NOW - (minAgo + 5) * 60_000), finishedAt: new Date(NOW - minAgo * 60_000),
});
const other = (minAgo: number): NetworkFaultRunRow => ({
  status: "failed", error: "lint failed", startedAt: new Date(NOW - (minAgo + 5) * 60_000), finishedAt: new Date(NOW - minAgo * 60_000),
});
const ok = (minAgo: number): NetworkFaultRunRow => ({
  status: "succeeded", error: null, startedAt: new Date(NOW - (minAgo + 5) * 60_000), finishedAt: new Date(NOW - minAgo * 60_000),
});

describe("isNetworkFaultText", () => {
  // LAC-10516: the hold shipped matching only the 12-14 wording. The adapter reworded to
  // "Connection refused (ECONNREFUSED)" and the gate went blind for 1187 runs in 22h.
  it.each([
    ECONNREFUSED,
    ENOTFOUND,
    "API Error: connection refused",
    "read ECONNRESET",
    "connect EHOSTUNREACH 192.168.1.2:443",
    GIT_UNRESOLVED,
    GIT_REFUSED,
    "fatal: unable to access 'https://github.com/x/y': Couldn\u2019t connect to server",
  ])("classifies %s as a network fault", (error) => {
    expect(isNetworkFaultText(error)).toBe(true);
  });

  it.each(["lint failed", "connection pool exhausted", "Error: assertion failed", null, undefined])(
    "does not classify %s as a network fault",
    (error) => {
      expect(isNetworkFaultText(error)).toBe(false);
    },
  );

  // Deliberate exclusion, asserted so a future widening has to argue with the evidence rather
  // than add it back silently: ETIMEDOUT measured ZERO rows in 30 days on this fleet, and it is
  // the shape a wedged control-plane database writes. Backing automatic runs off that signal
  // would quiet the fleet on the one fault that is not the uplink.
  it("excludes ETIMEDOUT on purpose: 0 rows in 30 days, and it is the wedged-database shape", () => {
    expect(isNetworkFaultText("connect ETIMEDOUT 160.79.104.10:443")).toBe(false);
  });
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

  it("replays the 2026-12-18 window: 3 consecutive ECONNREFUSED terminations hold the next start at least 5 min", () => {
    // Measured gaps in that window: 746 of 1148 under 10 min, FE's own 143 averaged 9 min.
    const rows = [fault(0, "failed", ECONNREFUSED), fault(9, "failed", ECONNREFUSED), fault(18, "failed", ECONNREFUSED)];
    const until = networkFaultHoldUntil(rows, NOW);
    expect(until - NOW).toBeGreaterThanOrEqual(NETWORK_FAULT_HOLD.baseMs);
  });

  it("holds across the two wordings mixed, as the window itself was (1169 ECONNREFUSED + 7 ENOTFOUND)", () => {
    const rows = [fault(1, "failed", ECONNREFUSED), fault(10, "failed", ENOTFOUND), fault(20, "failed", ECONNREFUSED)];
    expect(networkFaultHoldUntil(rows, NOW)).toBe(NOW - 60_000 + NETWORK_FAULT_HOLD.baseMs);
  });

  it("holds a worktree-prepare cluster, which carries git's wording and no errno (2026-12-15..16, 77 rows)", () => {
    const rows = [fault(1, "failed", GIT_UNRESOLVED), fault(10, "failed", GIT_UNRESOLVED), fault(20, "failed", GIT_REFUSED)];
    expect(networkFaultHoldUntil(rows, NOW)).toBe(NOW - 60_000 + NETWORK_FAULT_HOLD.baseMs);
  });
});
