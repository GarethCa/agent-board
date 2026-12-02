/**
 * Playwright workers when `AGENT_BOARD_E2E_WORKERS` is unset: 4 on a quiet machine, 3 once the one-minute load average
 * passes three quarters of the cores, and 2 once it passes one per core. On a 10-core Mac a fifth of the e2e tests took
 * 217 s on 3 workers, 182 s on 4 and 179 s on 5; 5 drove the load to 22 and two tests failed for want of time.
 */
const QUIET_WORKERS = 4;
const LOADED_WORKERS = 3;
const BUSY_WORKERS = 2;

/**
 * The screenshots' own limit: a shot taken beside more apps rendering is likelier to catch one mid-paint, and their
 * baselines were all taken with 3 at once.
 */
const VISUAL_WORKERS = 3;

/** The screenshots' worker limit: `VISUAL_WORKERS`, or none of their own when `AGENT_BOARD_E2E_WORKERS` sets the count. */
export function visualWorkers(env: NodeJS.ProcessEnv): number | undefined {
  return env.AGENT_BOARD_E2E_WORKERS === undefined ? VISUAL_WORKERS : undefined;
}

export function defaultWorkers(loadAverage: number, cores: number): number {
  if (loadAverage > cores) return BUSY_WORKERS;
  return loadAverage > cores * 0.75 ? LOADED_WORKERS : QUIET_WORKERS;
}
