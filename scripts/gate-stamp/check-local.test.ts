/**
 * The merge gate (scripts/check-local.sh) on a fake `pnpm` whose steps all pass, and whose e2e run reports a test that
 * passed only on a retry. git reads a throwaway repo (GIT_DIR), so the tree's being clean or not is up to the test.
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readStamp, readTreeStamp } from './stamp.ts';
import { readRecord } from '../gate-results/results.ts';

const gate = join(import.meta.dirname, '..', 'check-local.sh');
let dir: string | undefined;
let group: number | undefined;

afterEach(() => {
  if (group !== undefined) try { process.kill(-group, 'SIGKILL'); } catch { /* gone already */ }
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  group = dir = undefined;
});

const FLAKY_REPORT = {
  suites: [{ title: 'board.spec.ts', specs: [{ title: 'drags a tile', file: 'board.spec.ts', line: 12, tests: [{ projectName: 'app', status: 'flaky' }] }] }],
};

interface GateOptions {
  /** Leaves an untracked file in the gate's repo. */
  dirty?: boolean;
  /** The one `pnpm` script that fails, e.g. `lint`. */
  failing?: string;
  /** Leaves a flaky e2e report in the log dir, as an earlier run would, and has this run's e2e write none. */
  staleReport?: boolean;
  /** Has the e2e run finish two of its four tests, one of them failing, and then hang. */
  stuck?: boolean;
  /** Leaves a cut-off e2e run's progress and a failed visual run's report in the log dir, and has this run's e2e hang before it lists a test and its visual fail with no report. */
  staleCut?: boolean;
}

const PROGRESS = ['{"tests":[["a","x.spec.ts:1"],["b","x.spec.ts:9"],["c","y.spec.ts:3"],["d","board-perf.spec.ts:4"]]}', '{"id":"a","outcome":"passed"}', '{"id":"b","outcome":"failed"}'];

const FAILED_REPORT = {
  suites: [{ title: 'visual/chat.spec.ts', specs: [{ title: 'a chat', file: 'visual/chat.spec.ts', line: 3, tests: [{ projectName: 'visual', status: 'unexpected', results: [{ status: 'failed' }] }] }] }],
};

/** Runs the gate with every step passing but `failing`, or the e2e when `stuck`. */
async function runGate(args: string[], { dirty = false, failing, staleReport = false, stuck = false, staleCut = false }: GateOptions = {}): Promise<{ code: number | null; output: string; sha: string; stamps: string; tree: string }> {
  dir = mkdtempSync(join(tmpdir(), 'ab-gate-'));
  const bin = join(dir, 'bin');
  const repo = join(dir, 'repo');
  const calls = join(dir, 'calls');
  mkdirSync(bin);
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  writeFileSync(join(repo, 'README.md'), 'x\n');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'x');
  if (dirty) writeFileSync(join(repo, 'new.txt'), 'x\n');
  writeFileSync(join(dir, 'e2e.json'), JSON.stringify(FLAKY_REPORT));
  writeFileSync(join(dir, 'progress'), PROGRESS.join('\n'));
  const logs = join(dir, 'logs');
  mkdirSync(logs);
  if (staleReport) writeFileSync(join(logs, 'e2e.json'), JSON.stringify(FLAKY_REPORT));
  if (staleCut) {
    writeFileSync(join(logs, 'e2e.progress'), PROGRESS.join('\n'));
    writeFileSync(join(logs, 'visual.json'), JSON.stringify(FAILED_REPORT));
  }
  writeFileSync(
    join(bin, 'pnpm'),
    [
      '#!/bin/sh',
      `echo "$*" >> ${calls}`,
      '[ "$1" = preflight ] && echo "preflight: WARN: git is Intel-only" >&2',
      // The e2e run (`pnpm test:e2e …`) reports a flaky test; the visual run (`pnpm --filter …`) none.
      stuck ? `[ "$1" = test:e2e ] && { cp ${join(dir, 'progress')} "$CHECK_PROGRESS_FILE"; exec sleep 60; }` : '',
      staleCut ? 'case "$1" in test:e2e) exec sleep 60 ;; --filter) exit 1 ;; esac' : '',
      staleReport ? '' : `case "$1" in test:e2e) cp ${join(dir, 'e2e.json')} "$PLAYWRIGHT_JSON_OUTPUT_FILE" ;; --filter) echo '{"suites":[]}' > "$PLAYWRIGHT_JSON_OUTPUT_FILE" ;; esac`,
      failing === undefined ? '' : `[ "$1" = ${failing} ] && exit 1`,
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'pnpm'), 0o755);
  const stamps = join(dir, 'stamps');
  const child = spawn('sh', [gate, ...args], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GIT_DIR: join(repo, '.git'),
      GIT_WORK_TREE: repo,
      CHECK_LOG_DIR: logs,
      CHECK_STAMP_DIR: stamps,
      AGENT_BOARD_E2E_LOCK: join(dir, 'e2e.lock'),
      ...(stuck || staleCut ? { CHECK_STALL_MIN: '0.05' } : {}),
    },
  });
  group = child.pid;
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { code, output: `${output}\n${readFileSync(calls, 'utf8')}`, sha: git('rev-parse', 'HEAD'), stamps, tree: git('rev-parse', 'HEAD^{tree}') };
}

it('passes a run whose e2e test passed only on a retry, names the test as flaky, and stamps the commit green', async () => {
  const { code, output, sha, stamps, tree } = await runGate([]);

  expect(code).toBe(0);
  expect(output).toMatch(/\| `e2e` \| pass, 1 flaky \| \d+s \|/);
  expect(output).toMatch(/\| `visual` \| pass \| \d+s \|/);
  expect(output).toContain('- [app] board.spec.ts:12 › drags a tile');
  // The pre-flight's warning is said in the gate's own output, not only in its log.
  expect(output).toMatch(/^preflight: WARN: git is Intel-only$/m);
  // The Electron runs get their retries and a JSON report.
  expect(output).toContain('test:e2e --retries 2 --reporter list,json,../../scripts/e2e-progress/reporter.ts --update-snapshots none');
  expect(output).toMatch(/--filter @agent-board\/desktop test:visual .*--retries 2 --reporter list,json,..\/..\/scripts\/e2e-progress\/reporter.ts --update-snapshots none/);
  expect(readStamp(stamps, sha)).toBeInstanceOf(Date);
  // The pass is recorded against the tree too, with the commit that ran it, so a squash merge of the same code counts.
  expect(readTreeStamp(stamps, tree)).toMatchObject({ commit: sha, at: readStamp(stamps, sha) });
  // The unit run writes a JSON report for the result record, which says every step passed.
  expect(output).toContain('test --reporter=default --reporter=json --outputFile.json=');
  expect(readRecord(join(stamps, 'results'), tree)?.steps).toEqual(Object.fromEntries(['preflight', 'lint', 'typecheck', 'test', 'build', 'e2e', 'visual', 'markdownlint', 'knip'].map((step) => [step, { outcome: 'pass' }])));
});

it('stops an e2e run in which no test finishes any more, says how far it got, and records the tests it still owes', async () => {
  const { code, output, stamps, tree } = await runGate([], { stuck: true });

  expect(code).toBe(1);
  expect(output).toMatch(/\| `e2e` \| FAIL: no test finished for 0\.05 min \(1 passed, 1 failed, 2 never ran\) \| \d+s \|/);
  // The visual run wrote no progress file and ended within the stall limit.
  expect(output).toMatch(/\| `visual` \| pass \|/);
  expect(readRecord(join(stamps, 'results'), tree)?.steps.e2e).toEqual({ outcome: 'TIMEOUT', unfinished: ['board-perf.spec.ts:4', 'x.spec.ts:9', 'y.spec.ts:3'] });
  // A record, and no green stamp.
  expect(readdirSync(stamps)).toEqual(['results']);
});

it("takes nothing from an earlier run's progress and reports in a reused log dir", async () => {
  const { output, stamps, tree } = await runGate([], { staleCut: true });

  expect(output).toMatch(/\| `e2e` \| FAIL: no test finished for 0\.05 min \| \d+s \|/);
  const steps = readRecord(join(stamps, 'results'), tree)?.steps;
  expect(steps?.e2e).toEqual({ outcome: 'TIMEOUT' });
  expect(steps?.visual).toEqual({ outcome: 'FAIL' });
});

it('writes no stamp or result record from a tree with uncommitted changes', async () => {
  const { code, stamps } = await runGate([], { dirty: true });

  expect(code).toBe(0);
  expect(() => readdirSync(stamps)).toThrow();
});

it('writes no stamp from a run with a failed step, but a result record of what failed and what did not run', async () => {
  const { code, output, stamps, tree } = await runGate([], { failing: 'lint' });

  expect(code).toBe(1);
  expect(output).toMatch(/\| `lint` \| FAIL \|/);
  expect(readdirSync(stamps)).toEqual(['results']);
  expect(readTreeStamp(stamps, tree)).toBeUndefined();
  expect(readRecord(join(stamps, 'results'), tree)?.steps).toMatchObject({ lint: { outcome: 'FAIL' }, typecheck: { outcome: 'pass' }, test: { outcome: 'not run' }, e2e: { outcome: 'not run' } });
});

it('stops before the unit tests when a quick check fails, as the gate can no longer pass', async () => {
  const { code, output } = await runGate([], { failing: 'knip' });

  expect(code).toBe(1);
  expect(output).toMatch(/\| `knip` \| FAIL \|/);
  expect(output).toMatch(/\| `build` \| pass \|/);
  for (const step of ['test', 'e2e', 'visual']) expect(output).toContain(`| \`${step}\` | not run: a quick check failed | |`);
  expect(output).not.toMatch(/^test( |$)/m);
  expect(output).not.toContain('test:e2e');
});

it('runs nothing else when the pre-flight fails', async () => {
  const { code, output, stamps } = await runGate([], { failing: 'preflight' });

  expect(code).toBe(1);
  expect(output).toMatch(/\| `preflight` \| FAIL \|/);
  for (const step of ['lint', 'typecheck', 'test', 'build', 'e2e', 'visual', 'markdownlint', 'knip']) {
    expect(output).toContain(`| \`${step}\` | not run: the pre-flight failed | |`);
  }
  // The fake pnpm logs each call it gets: the pre-flight's was the only one.
  expect(output.trim().split('\n').at(-1)).toBe('preflight');
  expect(output).not.toMatch(/^(lint|build|test)( |$)/m);
  // No stamp; the result record says what to rerun.
  expect(readdirSync(stamps)).toEqual(['results']);
});

it("reads no flaky tests from an earlier run's report left in a reused log dir", async () => {
  const { code, output } = await runGate([], { staleReport: true });

  expect(code).toBe(0);
  expect(output).toMatch(/\| `e2e` \| pass \| \d+s \|/);
  expect(output).not.toContain('Flaky');
});

it('--quick runs all but the visual and e2e steps, and writes no stamp', async () => {
  const { code, output, stamps } = await runGate(['--quick']);

  expect(code).toBe(0);
  expect(output).toContain('Quick Local checks');
  for (const step of ['preflight', 'lint', 'typecheck', 'test', 'build', 'markdownlint', 'knip']) expect(output).toMatch(new RegExp(`\\| \`${step}\` \\| pass \\|`));
  for (const step of ['e2e', 'visual']) expect(output).not.toContain(`| \`${step}\` |`);
  expect(output).not.toContain('test:e2e');
  expect(() => readdirSync(stamps)).toThrow();
});
