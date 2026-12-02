/**
 * Mach port growth during a run (see ports.ts). The gate starts `watch` and prints `note` beside its table; `run` with
 * '-' watches any run by hand:
 *
 *   node scripts/mach-ports/main.ts watch <pid> <log-file> [seconds]   samples in the background into a fresh log until <pid> exits,
 *                                                                      writing <log-file>.warn the moment oahd has risen by 1,000
 *   node scripts/mach-ports/main.ts run <pid> <log-file|-> [seconds]   the same in the foreground; '-' prints each sample
 *   node scripts/mach-ports/main.ts note <log-file> <pid>              prints the growth since the log's first sample
 */
import { readGrowthNote, startPortWatch, watchInto } from './ports.ts';

const [command, first, second, third] = process.argv.slice(2);
const pid = (value: string | undefined): number | undefined => (value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined);
const seconds = (value: string | undefined): number => (value !== undefined && Number(value) > 0 ? Number(value) : 15);

if (command === 'watch' && pid(first) !== undefined && second !== undefined) {
  startPortWatch(pid(first)!, second, seconds(third));
} else if (command === 'run' && pid(first) !== undefined && second !== undefined) {
  await watchInto(pid(first)!, second, seconds(third));
} else if (command === 'note' && first !== undefined && pid(second) !== undefined) {
  const note = await readGrowthNote(first, pid(second)!);
  if (note !== undefined) console.log(`\n${note}`);
} else {
  console.error('usage: main.ts watch <pid> <log-file> [seconds] | run <pid> <log-file|-> [seconds] | note <log-file> <pid>');
  process.exit(2);
}
