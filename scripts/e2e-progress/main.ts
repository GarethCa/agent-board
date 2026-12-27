/**
 * Prints how many tests a cut-off Playwright run passed, failed and never ran (progress.ts), for check-local.sh's
 * table. Prints nothing for a run that never listed its tests.
 *
 *   node scripts/e2e-progress/main.ts <progress-file>
 */
import { countsNote } from './progress.ts';

const [path] = process.argv.slice(2);
if (path === undefined) {
  console.error('usage: main.ts <progress-file>');
  process.exit(2);
}
const note = countsNote(path);
if (note !== undefined) console.log(note);
