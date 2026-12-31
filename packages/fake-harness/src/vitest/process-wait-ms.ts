/**
 * How long a wait in a test of real processes may take: `expect.poll` (PROCESS_TEST_LIMITS in vitest.shared.ts) and
 * `vi.waitFor` and `vi.waitUntil` (process-waits.ts). On its own, as the config can't import a setup file.
 */
export const PROCESS_WAIT_MS = 10_000;
