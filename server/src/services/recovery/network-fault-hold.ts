/**
 * LAC-10377: failure-side backoff for automatic runs on an intermittent uplink.
 *
 * LAC-6885 gated scheduled retries on a live DNS probe. On a flapping link (phone
 * hotspot, venue Wi-Fi) the probe passes at the moment of the check, so that gate
 * never fires, and the runs it would have held reached the API, worked, and lost the
 * connection mid-flight. Measured 2026-12-14..17: 1103 runs carrying ENOTFOUND, 693 of
 * them spawned by `issue_recovery_action_restored`, a path the retry gate never saw.
 * The automatic-run brake did not trip either: it counts only runs that failed before
 * starting, so a mid-flight ENOTFOUND reads as "healthy".
 *
 * This gate reads the FAILURE side. N consecutive network-fault terminations with no
 * success since back the next automatic start off exponentially. It keys on the error
 * TEXT, not `error_code`, because the adapter files one fault as both `adapter_failed`
 * and `claude_transient_upstream`.
 */
export const NETWORK_FAULT_HOLD = {
  /** Consecutive network-fault terminations before any hold applies. */
  minStreak: 3,
  /** Hold after the minStreak-th fault; doubles per further fault. */
  baseMs: 5 * 60_000,
  maxMs: 90 * 60_000,
  /** A fault older than this no longer counts. Must exceed minStreak x maxMs or the streak decays under its own backoff. */
  lookbackMs: 24 * 60 * 60_000,
  /** A run started after the last fault and still running is the recovery probe. */
  probeInFlightMs: 10 * 60_000,
  probeInFlightRecheckMs: 30_000,
  cacheTtlMs: 5_000,
  rowLimit: 60,
} as const;

// LAC-10516: the first cut listed only the codes seen in the 2026-12-14 window. The adapter
// reworded to "Connection refused ... (ECONNREFUSED)" and the gate saw nothing: 1187 unheld
// automatic retries in 22h on 2026-12-18..19, 0 successes, 1169 of them ECONNREFUSED. Match the
// error CODE and the prose, because either half of the adapter's wording can change alone.
//
// The last two alternatives are GIT's wording, not the adapter's. Preparing a managed worktree
// clones over https, so the same uplink outage is also reported by git and never carries an
// errno at all. Measured over 30 days on this company's heartbeat_runs: 75 rows
// "Could not resolve host", 2 "Couldn't connect to server", clustered on 12-15/12-16 (37 of
// them automatic retries, 3 agents), and none of the 77 was a branch or repo defect.
//
// ETIMEDOUT and EAI_AGAIN are deliberately absent as additions. Both measured ZERO rows in
// those 30 days, so neither buys anything, and ETIMEDOUT is the shape a WEDGED CONTROL-PLANE
// DATABASE writes. Classifying that as an uplink fault would back the fleet off the very
// signal that says the database is stuck. EAI_AGAIN and ENODATA stay only because LAC-10377
// shipped them; narrowing an already-live classifier is not this ticket.
const NETWORK_FAULT_RE =
  /\b(?:ENOTFOUND|EAI_AGAIN|ENODATA|ENETDOWN|ENETUNREACH|ECONNREFUSED|ECONNRESET|EHOSTUNREACH)\b|connection refused|could not resolve host|couldn['\u2019]t connect to server/i;

export type NetworkFaultRunRow = {
  status: string;
  error: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
};

export function isNetworkFaultText(error: string | null | undefined): boolean {
  return typeof error === "string" && NETWORK_FAULT_RE.test(error);
}

/**
 * `rows` newest first. Returns the epoch ms before which no automatic run should
 * start, or 0 when nothing is held.
 */
export function networkFaultHoldUntil(rows: NetworkFaultRunRow[], nowMs: number): number {
  let streak = 0;
  let lastFaultAt = 0;
  let newestRunningStart = 0;
  for (const row of rows) {
    if (row.status === "running") {
      const startedAt = row.startedAt?.getTime() ?? 0;
      if (nowMs - startedAt < NETWORK_FAULT_HOLD.probeInFlightMs) newestRunningStart = Math.max(newestRunningStart, startedAt);
      continue;
    }
    const finishedAt = row.finishedAt?.getTime() ?? 0;
    if (!finishedAt || nowMs - finishedAt > NETWORK_FAULT_HOLD.lookbackMs) break;
    if (row.status === "succeeded") break;
    if (!isNetworkFaultText(row.error)) continue;
    streak += 1;
    if (finishedAt > lastFaultAt) lastFaultAt = finishedAt;
  }
  if (streak < NETWORK_FAULT_HOLD.minStreak) return 0;
  const backoff = Math.min(
    NETWORK_FAULT_HOLD.maxMs,
    NETWORK_FAULT_HOLD.baseMs * 2 ** (streak - NETWORK_FAULT_HOLD.minStreak),
  );
  const until = lastFaultAt + backoff;
  if (until > nowMs) return until;
  // Backoff elapsed. Let one start through: if a run is already in flight since the
  // last fault it is the probe, so hold the rest until it reports.
  return newestRunningStart > lastFaultAt ? nowMs + NETWORK_FAULT_HOLD.probeInFlightRecheckMs : 0;
}
