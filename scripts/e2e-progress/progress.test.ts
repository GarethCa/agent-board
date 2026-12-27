import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { countsNote, readProgress, unfinishedTests } from './progress.ts';
import ProgressReporter, { type ReportedSuite, type ReportedTest } from './reporter.ts';

const DIR = '/repo/apps/desktop/e2e';
let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const test = (id: string, file: string, line: number, more: Partial<ReportedTest> = {}): ReportedTest => ({ id, expectedStatus: 'passed', location: { file: `${DIR}/${file}`, line }, ...more });
/** A run's suites as Playwright nests them: the root, a project, its spec files. */
const suiteOf = (files: Record<string, ReportedTest[]>): ReportedSuite => ({
  suites: [{
    project: () => ({ testDir: DIR }),
    suites: Object.entries(files).map(([file, tests]) => ({ location: { file: `${DIR}/${file}`, line: 0 }, suites: [], allTests: () => tests })),
    allTests: () => Object.values(files).flat(),
  }],
  allTests: () => Object.values(files).flat(),
});

/** Reports a run to a real progress file; `ends` are the tries that finished, in order. */
function report(files: Record<string, ReportedTest[]>, ends: [ReportedTest, string][]): { path: string; reporter: ProgressReporter } {
  dir = mkdtempSync(join(tmpdir(), 'ab-progress-'));
  const path = join(dir, 'e2e.progress');
  const reporter = new ProgressReporter({}, path);
  reporter.onBegin({}, suiteOf(files));
  for (const [ended, status] of ends) reporter.onTestEnd(ended, { status });
  return { path, reporter };
}

describe('the progress of a run that was cut off', () => {
  it('counts what passed, failed and never ran, and names the unfinished tests by file and line', () => {
    const [a, b, c, d] = [test('a', 'zones.spec.ts', 12), test('b', 'zones.spec.ts', 40), test('c', 'tiles.spec.ts', 7), test('d', 'board-perf.spec.ts', 9)];
    const { path } = report({ 'zones.spec.ts': [a, b], 'tiles.spec.ts': [c], 'board-perf.spec.ts': [d] }, [[a, 'passed'], [b, 'failed']]);
    expect(countsNote(path)).toBe('1 passed, 1 failed, 2 never ran');
    expect(unfinishedTests(path)).toEqual(['board-perf.spec.ts:9', 'tiles.spec.ts:7', 'zones.spec.ts:40']);
  });

  it('takes the last try of a test: one that passed on a retry passed, one whose retry never came failed', () => {
    const [a, b] = [test('a', 'zones.spec.ts', 12), test('b', 'zones.spec.ts', 40)];
    const { path } = report({ 'zones.spec.ts': [a, b] }, [[a, 'timedOut'], [b, 'failed'], [a, 'passed']]);
    expect(countsNote(path)).toBe('1 passed, 1 failed, 0 never ran');
    expect(unfinishedTests(path)).toEqual(['zones.spec.ts:40']);
  });

  it('names a line once while any of the tests on it is unfinished, as a loop writes several there', () => {
    const [a, b, c] = [test('a', 'keep.spec.ts', 18), test('b', 'keep.spec.ts', 18), test('c', 'keep.spec.ts', 18)];
    const { path } = report({ 'keep.spec.ts': [a, b, c] }, [[a, 'passed']]);
    expect(unfinishedTests(path)).toEqual(['keep.spec.ts:18']);
  });

  it('takes a test skipped on purpose as done, and one skipped or interrupted by the run as never run', () => {
    const [a, b, c, d] = [test('a', 'x.spec.ts', 1, { expectedStatus: 'skipped' }), test('b', 'x.spec.ts', 2), test('c', 'x.spec.ts', 3), test('d', 'x.spec.ts', 4, { expectedStatus: 'failed' })];
    const { path } = report({ 'x.spec.ts': [a, b, c, d] }, [[a, 'skipped'], [b, 'skipped'], [c, 'interrupted'], [d, 'failed']]);
    expect(countsNote(path)).toBe('1 passed, 1 skipped, 0 failed, 2 never ran');
    expect(unfinishedTests(path)).toEqual(['x.spec.ts:2', 'x.spec.ts:3']);
  });

  it('names the whole spec file for a test written in a helper, whose line is not in the spec', () => {
    const { path } = report({ 'x.spec.ts': [test('a', 'helper.ts', 5)] }, []);
    expect(unfinishedTests(path)).toEqual(['x.spec.ts']);
  });

  it.each([
    "test.describe.serial('a pair', () => {});",
    "test.describe.configure({ mode: 'serial' });",
  ])('names the whole spec file for a test of a spec with a serial group, as it may need the test before it: %s', (source) => {
    dir = mkdtempSync(join(tmpdir(), 'ab-progress-'));
    const specs = join(dir, 'e2e');
    mkdirSync(specs);
    const path = join(dir, 'e2e.progress');
    const listed = (id: string, file: string, line: number) => test(id, '', line, { location: { file: join(specs, file), line } });
    writeFileSync(join(specs, 'pair.spec.ts'), source);
    writeFileSync(join(specs, 'plain.spec.ts'), "test('alone', () => {});");
    const tests = [listed('a', 'pair.spec.ts', 3), listed('b', 'pair.spec.ts', 9), listed('c', 'plain.spec.ts', 1)];
    const reporter = new ProgressReporter({}, path);
    const files = ['pair.spec.ts', 'plain.spec.ts'].map((file) => ({ location: { file: join(specs, file), line: 0 }, suites: [], allTests: () => tests.filter((each) => each.location.file.endsWith(file)) }));
    reporter.onBegin({}, { suites: [{ project: () => ({ testDir: specs }), suites: files, allTests: () => tests }], allTests: () => tests });
    reporter.onTestEnd(tests[0]!, { status: 'passed' });
    expect(countsNote(path)).toBe('1 passed, 0 failed, 2 never ran');
    expect(unfinishedTests(path)).toEqual(['pair.spec.ts', 'plain.spec.ts:1']);
  });

  it('counts a test whose line was cut mid-write as never run', () => {
    const a = test('a', 'x.spec.ts', 1);
    const { path } = report({ 'x.spec.ts': [a] }, [[a, 'passed']]);
    const whole = readFileSync(path, 'utf8');
    expect(readProgress(whole)!.passed).toBe(1);
    expect(readProgress(whole.slice(0, -5))).toMatchObject({ passed: 0, neverRan: 1 });
  });

  it('pins nothing on a run that has an error no test owns, or whose tests all finished', () => {
    const [a, b] = [test('a', 'x.spec.ts', 1), test('b', 'x.spec.ts', 2)];
    const errored = report({ 'x.spec.ts': [a, b] }, [[a, 'passed']]);
    errored.reporter.onError();
    expect(unfinishedTests(errored.path)).toBeUndefined();
    rmSync(dir!, { recursive: true });
    expect(unfinishedTests(report({ 'x.spec.ts': [a, b] }, [[a, 'passed'], [b, 'passed']]).path)).toBeUndefined();
  });

  it('says nothing of a run that never listed its tests', () => {
    expect(countsNote('/nowhere/e2e.progress')).toBeUndefined();
    expect(unfinishedTests('/nowhere/e2e.progress')).toBeUndefined();
    expect(readProgress('')).toBeUndefined();
  });

  it('writes nothing when no gate asked for progress', () => {
    const reporter = new ProgressReporter({}, undefined);
    const a = test('a', 'x.spec.ts', 1);
    expect(() => { reporter.onBegin({}, suiteOf({ 'x.spec.ts': [a] })); reporter.onTestEnd(a, { status: 'passed' }); reporter.onError(); }).not.toThrow();
  });
});
