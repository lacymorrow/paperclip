import { parseObject } from "../../adapters/utils.js";

/**
 * The per-run turn cap is `adapterConfig.maxTurnsPerRun`: the number local harnesses pass to
 * `--max-turns`, and the one a killed run reports back as `num_turns = cap + 1`.
 *
 * Dispatch records the resolved value on the run row so a later read can tell a cap change from a
 * regression without joining to the agent row, which may have moved since (LAC-10628). `null`
 * means the run was dispatched with no cap, which is a different claim from a row written before
 * the field existed and therefore carries no key at all.
 */
export function dispatchedMaxTurnsPerRun(adapterConfig: unknown): number | null {
  const configured = parseObject(adapterConfig).maxTurnsPerRun;
  return typeof configured === "number" && Number.isFinite(configured) && configured > 0
    ? configured
    : null;
}
