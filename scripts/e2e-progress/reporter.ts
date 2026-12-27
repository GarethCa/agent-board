/**
 * The Playwright reporter that keeps a run's progress file (progress.ts) in $CHECK_PROGRESS_FILE. The gates add it to
 * their e2e and visual runs, beside `list` and `json`. It types only what it reads, as Playwright is installed for the
 * desktop app and not for these scripts.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import type { ListedTest, ProgressLine } from './progress.ts';

interface Location {
  file: string;
  line: number;
}
export interface ReportedTest {
  id: string;
  expectedStatus: string;
  location: Location;
}
export interface ReportedSuite {
  location?: Location;
  suites: ReportedSuite[];
  allTests: () => ReportedTest[];
  project?: () => { testDir: string } | undefined;
}

/**
 * Whether the spec has a serial group, whose tests may need the ones before them. Read from its source, as Playwright
 * gives reporters no public way to ask.
 */
function hasSerialGroup(spec: string): boolean {
  try {
    return /\bdescribe\.serial\b|\bmode:\s*['"]serial['"]/.test(readFileSync(spec, 'utf8'));
  } catch {
    return false;
  }
}

export default class ProgressReporter {
  private readonly path: string | undefined;

  /** Playwright passes its options alone; `path` is for the tests. */
  constructor(_options: unknown, path: string | undefined = process.env.CHECK_PROGRESS_FILE) {
    this.path = path;
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(_config: unknown, root: ReportedSuite): void {
    const tests: ListedTest[] = [];
    for (const project of root.suites) {
      const testDir = project.project?.()?.testDir ?? '';
      for (const file of project.suites) {
        const all = file.allTests();
        const spec = file.location?.file ?? all[0]?.location.file ?? '';
        const whole = hasSerialGroup(spec);
        for (const test of all) {
          const name = relative(testDir, spec).split(sep).join('/');
          // Playwright finds a test by the spec file it runs in, so a line in a helper would find nothing.
          tests.push([test.id, !whole && test.location.file === spec ? `${name}:${test.location.line}` : name]);
        }
      }
    }
    if (this.path !== undefined) writeFileSync(this.path, `${JSON.stringify({ tests } satisfies ProgressLine)}\n`);
  }

  onTestEnd(test: ReportedTest, { status }: { status: string }): void {
    // Skipped without the test asking, or interrupted: the run stopped it, so it has not run.
    if (status === 'interrupted' || (status === 'skipped' && test.expectedStatus !== 'skipped')) return;
    this.append({ id: test.id, outcome: status === 'skipped' ? 'skipped' : status === test.expectedStatus ? 'passed' : 'failed' });
  }

  onError(): void {
    this.append({ error: true });
  }

  private append(line: ProgressLine): void {
    if (this.path !== undefined) appendFileSync(this.path, `${JSON.stringify(line)}\n`);
  }
}
