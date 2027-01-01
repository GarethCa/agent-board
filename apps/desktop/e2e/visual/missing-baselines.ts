import { existsSync } from 'node:fs';
import { join } from 'node:path';

const SNAPSHOTS = join(import.meta.dirname, '..', 'visual.spec.ts-snapshots');

/**
 * Those of `shots` with no baseline for this platform, or none if the run writes what is missing: into the baselines, or
 * into a folder of its own (`sh scripts/visual.sh fresh`), where a new shot must not keep its test from taking the rest.
 */
export function missingBaselines(shots: string[], updateSnapshots: string): string[] {
  if (updateSnapshots === 'all' || updateSnapshots === 'changed' || process.env.AGENT_BOARD_VISUAL_PICTURES !== undefined) return [];
  return shots.filter((shot) => !existsSync(join(SNAPSHOTS, `${shot}-visual-${process.platform}.png`)));
}
