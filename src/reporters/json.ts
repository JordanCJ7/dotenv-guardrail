import type { CheckResult } from '../types.js';

/**
 * Format a `CheckResult` as deterministic, machine-readable JSON
 * suitable for coding agents, scripts, and CI pipelines.
 */
export function formatJson(result: CheckResult): string {
  return JSON.stringify(result, null, 2);
}
