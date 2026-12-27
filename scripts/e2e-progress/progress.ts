/**
 * How far a Playwright run got, for a gate that has to cut it off: a killed run writes no JSON report, so reporter.ts
 * keeps this file as the run goes. One JSON value a line: first every test the run will take, then each try as it ends.
 * scripts/deadline watches the file grow to tell a slow run from a stuck one.
 */
import { readFileSync } from 'node:fs';

/** A test of the run: its ID and its place, `<spec file>:<line>` under the test dir, or the file alone when the test can't run by its line. */
export type ListedTest = [id: string, place: string];
export type TryOutcome = 'passed' | 'failed' | 'skipped';
export type ProgressLine = { tests: ListedTest[] } | { id: string; outcome: TryOutcome } | { error: true };

export interface Progress {
  passed: number;
  failed: number;
  /** Skipped by the test itself, not by the run stopping. */
  skipped: number;
  neverRan: number;
  /** Where the tests that failed or never ran are, sorted, each place once. */
  unfinished: string[];
  /** Whether the run had an error that no test owns. */
  errored: boolean;
}

function parse(line: string): ProgressLine | undefined {
  try {
    return JSON.parse(line) as ProgressLine;
  } catch {
    // The run was killed while writing it: that try counts for nothing.
    return undefined;
  }
}

/** Reads a progress file's text; undefined when the run never listed its tests. */
export function readProgress(text: string): Progress | undefined {
  let tests: ListedTest[] | undefined;
  let errored = false;
  // A test's last try decides: a failure whose retry never came stays one.
  const outcomes = new Map<string, TryOutcome>();
  for (const line of text.split('\n')) {
    const entry = parse(line);
    if (entry === undefined) continue;
    if ('tests' in entry) tests = entry.tests;
    else if ('error' in entry) errored = true;
    else outcomes.set(entry.id, entry.outcome);
  }
  if (tests === undefined) return undefined;
  const progress: Progress = { passed: 0, failed: 0, skipped: 0, neverRan: 0, unfinished: [], errored };
  const unfinished = new Set<string>();
  for (const [id, place] of tests) {
    const outcome = outcomes.get(id) ?? 'neverRan';
    progress[outcome] += 1;
    if (outcome === 'failed' || outcome === 'neverRan') unfinished.add(place);
  }
  progress.unfinished = [...unfinished].toSorted();
  return progress;
}

function readFile(path: string): Progress | undefined {
  try {
    return readProgress(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The counts of a cut-off run, for its row in the gate's table; undefined when it never listed its tests. */
export function countsNote(path: string): string | undefined {
  const progress = readFile(path);
  if (progress === undefined) return undefined;
  const { passed, skipped, failed, neverRan } = progress;
  return `${passed} passed, ${skipped > 0 ? `${skipped} skipped, ` : ''}${failed} failed, ${neverRan} never ran`;
}

/**
 * Where the tests a cut-off run still owes are. Undefined when they can't be named, so the whole step must run again:
 * no list, an error no test owns, or every test finished (what was cut off is then something else).
 */
export function unfinishedTests(path: string): string[] | undefined {
  const progress = readFile(path);
  return progress === undefined || progress.errored || progress.unfinished.length === 0 ? undefined : progress.unfinished;
}
