/**
 * Lists every visual baseline that differs from a run's own picture by any amount, worst first. `sh scripts/visual.sh
 * fresh` takes the pictures and runs this on them; to list them again:
 *
 *   node scripts/stale-baselines/main.ts <folder of pictures>
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { compareFolders, lines } from './stale.ts';

const pictures = process.argv[2];
if (pictures === undefined || !existsSync(pictures)) {
  console.error(pictures === undefined ? 'usage: node scripts/stale-baselines/main.ts <folder of pictures>' : `no pictures: ${pictures} doesn't exist`);
  process.exit(1);
}
const report = await compareFolders(join(import.meta.dirname, '../../apps/desktop/e2e/visual.spec.ts-snapshots'), pictures);
console.log(lines(report).join('\n'));
