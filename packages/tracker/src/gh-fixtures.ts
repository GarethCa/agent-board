import { readFileSync } from 'node:fs';
import { GhError } from './gh.ts';

/**
 * A `gh` runner for `gh api <path>` that answers from recorded answers keyed by path, and never runs gh. A path it has
 * no answer for fails, naming it; `refuse` makes one fail as gh would, with that stderr.
 */
export function replayGhApi(recorded: URL | Record<string, unknown>, refuse: Record<string, string> = {}) {
  const answers = recorded instanceof URL ? (JSON.parse(readFileSync(recorded, 'utf8')) as Record<string, unknown>) : recorded;
  const calls: string[][] = [];
  const run = (args: string[]): Promise<string> => {
    calls.push(args);
    const path = args[0] === 'api' ? args[1] : undefined;
    if (path !== undefined && refuse[path] !== undefined) return Promise.reject(new GhError('unavailable', `GitHub: ${refuse[path]}`, refuse[path]));
    if (path === undefined || !Object.hasOwn(answers, path)) return Promise.reject(new Error(`no recorded gh answer for ${args.join(' ')}`));
    return Promise.resolve(JSON.stringify(answers[path]));
  };
  return { run, calls };
}
