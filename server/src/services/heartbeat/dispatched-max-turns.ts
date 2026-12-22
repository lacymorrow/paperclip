import { parseObject } from "../../adapters/utils.js";

/**
 * The per-run turn cap is `adapterConfig.maxTurnsPerRun`: the number local harnesses pass to
 * `--max-turns`, and the one a killed run reports back as `num_turns = cap + 1`.
 *
 * `null` means no cap will be applied. The local adapters treat `0` and a missing key the same
 * way (the flag is omitted), so `0` resolves to no cap rather than a cap of zero turns.
 */
export function dispatchedMaxTurnsPerRun(adapterConfig: unknown): number | null {
  const configured = parseObject(adapterConfig).maxTurnsPerRun;
  return typeof configured === "number" && Number.isFinite(configured) && configured > 0
    ? configured
    : null;
}

/**
 * The dispatch record a claim writes to `runnerProfileJson.adapterDispatch`.
 *
 * Dispatch records the resolved cap so a later read can tell a cap change from a regression
 * without joining to the agent row, which may have moved since (LAC-10628). An uncapped dispatch
 * carries no `maxTurnsPerRun` key at all: `task-retry` and the chat failed-run retry both gate on
 * this object being nothing but a dispatch record, and leaving the shape of an uncapped run
 * untouched keeps every existing row comparable to a new one.
 */
export function adapterDispatchRecord(
  adapterType: string,
  adapterConfig: unknown,
): { adapterType: string; maxTurnsPerRun?: number } {
  const maxTurnsPerRun = dispatchedMaxTurnsPerRun(adapterConfig);
  return maxTurnsPerRun === null ? { adapterType } : { adapterType, maxTurnsPerRun };
}
