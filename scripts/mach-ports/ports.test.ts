import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatSample, growthNote, OAHD_WARN, parseSamples, parseTop, readSample, sampleOf, startPortWatch, warnFileOf, watchPorts, type Sample, type WatchDeps } from './ports.ts';

// As `top -l 1 -stats pid,ppid,ports,command` prints it: a header block, then the table, names cut to 16 characters.
const TOP = [
  'Processes: 659 total, 6 running, 653 sleeping, 3242 threads ',
  '2026/12/02 17:03:07',
  'Load Avg: 9.58, 7.43, 7.29 ',
  '',
  'PID    PPID  #PORTS COMMAND   ',
  '0      0     2700   kernel_task',
  '1      0     4253   launchd   ',
  '772*   1     13429  oahd      ',
  '774*   1     64665+ ecosystemanalyti',
  '900    1     70     ecosystemd',
  '500    1     40     node      ',
  '501    500   300    node      ',
  '502    501   25-    git       ',
  '503    1     12     Google Chrome He',
].join('\n');

const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 2, 17, minutes));

describe("top's table", () => {
  it('reads each row, past the header, with the marks top puts on pids and counts', () => {
    const rows = parseTop(TOP);
    expect(rows).toHaveLength(9);
    expect(rows[2]).toEqual({ pid: 772, ppid: 1, ports: 13429, command: 'oahd' });
    expect(rows[3]).toEqual({ pid: 774, ppid: 1, ports: 64665, command: 'ecosystemanalyti' });
    expect(rows[7]).toEqual({ pid: 502, ppid: 501, ports: 25, command: 'git' });
    expect(rows[8]!.command).toBe('Google Chrome He');
  });

  it('reads nothing from output without the table', () => {
    expect(parseTop('top: no such stat')).toEqual([]);
  });
});

describe('a sample', () => {
  const rows = parseTop(TOP);

  it("counts every process, each watched daemon by its cut name, and the root's own tree", () => {
    expect(sampleOf(rows, 500, at(0))).toEqual({
      at: at(0),
      total: 2700 + 4253 + 13429 + 64665 + 70 + 40 + 300 + 25 + 12,
      watched: { oahd: 13429, ecosystemanalyticsd: 64665, ecosystemd: 70 },
      ours: 40 + 300 + 25,
      ourTop: 'node:300',
    });
  });

  it('has no processes of its own once the root has gone, and no daemon that is not running', () => {
    const sample = sampleOf(rows.filter((row) => row.command !== 'oahd'), 4242, at(0));
    expect(sample).toMatchObject({ ours: 0, ourTop: '-' });
    expect(sample.watched).not.toHaveProperty('oahd');
  });

  it('leaves out the processes it is told to skip, and everything under them', () => {
    expect(sampleOf(rows, 500, at(0), [501])).toMatchObject({ ours: 40, ourTop: 'node:40' });
    expect(sampleOf(rows, 500, at(0), [500])).toMatchObject({ ours: 0, ourTop: '-' });
  });

  it('never loops on pid 0, its own parent', () => {
    expect(sampleOf(rows, 0, at(0)).ours).toBe(rows.reduce((sum, row) => sum + row.ports, 0));
  });

  it('reads back from its log line, names with spaces kept to one word', () => {
    const sample = sampleOf(rows, 1, at(3));
    expect(sample.ourTop).toBe('ecosystemanalyti:64665');
    const chrome = { ...sampleOf(rows, 503, at(4)) };
    expect(formatSample(chrome)).toContain('our-top=Google_Chrome_He:12');
    expect(parseSamples(`${formatSample(sample)}\nnot a sample\n\n${formatSample(chrome)}\n`)).toEqual([sample, chrome]);
  });

  it('reads a daemon that was not running as absent', () => {
    const line = '2026-12-02T17:00:00.000Z total=10 oahd=- ecosystemanalyticsd=5 ecosystemd=- ours=0 our-top=-';
    expect(parseSamples(line)).toEqual([{ at: at(0), total: 10, watched: { ecosystemanalyticsd: 5 }, ours: 0, ourTop: '-' }]);
  });
});

describe('the note a gate prints about ports', () => {
  const sample = (minutes: number, oahd: number, ours = 100): Sample => ({
    at: at(minutes),
    total: 150_000 + oahd * 2,
    watched: { oahd, ecosystemanalyticsd: 60_000 + oahd, ecosystemd: 70 },
    ours,
    ourTop: 'node:80',
  });

  it('says nothing without two samples', () => {
    expect(growthNote([])).toBeUndefined();
    expect(growthNote([sample(0, 10)])).toBeUndefined();
  });

  it("gives each daemon's growth and level, every process's, and the run's own peak", () => {
    const note = growthNote([sample(0, 100), sample(5, 160, 900), sample(10, 400)]);
    expect(note).toBe(
      'Mach ports over this run (10 min, scripts/mach-ports): oahd +300 to 400; ecosystemanalyticsd +300 to 60,400; ecosystemd +0 to 70; all processes +600. ' +
        "This run's own processes peaked at 900 ports (most: node, 80).",
    );
  });

  it("gives oahd's peak when it drained before the end, and a short run in seconds", () => {
    expect(growthNote([sample(0, 9000), { ...sample(0, 9500), at: new Date(at(0).getTime() + 10_000) }, { ...sample(0, 8000), at: new Date(at(0).getTime() + 21_000) }])).toMatch(
      /^Mach ports over this run \(21 s, scripts\/mach-ports\): oahd −1,000 to 8,000 \(peak \+500\); ecosystemanalyticsd −1,000 to 68,000 \(peak \+500\);/,
    );
  });

  it('warns when oahd rose by the threshold or more, even if it drained again: that many programs ran under Rosetta', () => {
    expect(growthNote([sample(0, 100), sample(10, 100 + OAHD_WARN - 1)])).not.toContain('Rosetta');
    const note = growthNote([sample(0, 100), sample(5, 100 + OAHD_WARN), sample(10, 100)])!;
    expect(note.split('\n')).toHaveLength(2);
    expect(note).toContain(`rose by ${OAHD_WARN.toLocaleString('en-GB')} ports during this run`);
    // oahd counts the whole machine's Rosetta starts: the warning mustn't pin them on this run.
    expect(note).toContain('anywhere on this machine, by this run or any other');
    expect(note).toContain('put a native tool first on PATH');
  });

  it("doesn't warn when oahd wasn't running at the start", () => {
    const none = { ...sample(0, 0), watched: { ecosystemd: 70 } };
    expect(growthNote([none, sample(10, 5000)])).not.toContain('Rosetta');
  });
});

describe('the sampler', () => {
  const fakeDeps = (overrides: Partial<WatchDeps>): WatchDeps => ({
    alive: () => false,
    sample: () => Promise.resolve(undefined),
    write: () => {},
    warn: () => {},
    wait: () => Promise.resolve(),
    ...overrides,
  });

  it('samples while the root runs, once more after it has gone, and waits between', async () => {
    let checks = 0;
    const lines: string[] = [];
    const waits: number[] = [];
    const one = sampleOf(parseTop(TOP), 500, at(0));
    await watchPorts(
      500,
      15,
      fakeDeps({
        alive: () => ++checks <= 2,
        sample: () => Promise.resolve(one),
        write: (line) => lines.push(line),
        wait: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      }),
    );
    expect(lines).toEqual([formatSample(one), formatSample(one), formatSample(one)]);
    expect(waits).toEqual([15_000, 15_000]);
  });

  it('skips a sample top failed to give', async () => {
    const lines: string[] = [];
    await watchPorts(500, 15, fakeDeps({ write: (line) => lines.push(line) }));
    expect(lines).toEqual([]);
  });

  it('warns once, mid-run, at the first sample oahd has risen by the threshold, not at the end', async () => {
    const rows = parseTop(TOP);
    const withOahd = (oahd: number): Sample => sampleOf(rows.map((row) => (row.command === 'oahd' ? { ...row, ports: oahd } : row)), 500, at(0));
    const series = [withOahd(100), withOahd(600), withOahd(100 + OAHD_WARN), withOahd(5000), withOahd(100)];
    const events: string[] = [];
    let checks = 0;
    await watchPorts(
      500,
      15,
      fakeDeps({
        alive: () => ++checks < series.length,
        sample: () => Promise.resolve(series[checks - 1]),
        write: () => events.push('sample'),
        warn: (warning) => events.push(warning.startsWith("oahd, Rosetta's translation daemon, rose by") ? 'warn' : warning),
      }),
    );
    expect(events).toEqual(['sample', 'sample', 'sample', 'warn', 'sample', 'sample']);
  });

  it('starts each watch on an empty log, without the last run\'s warning', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mach-ports-'));
    const log = join(dir, 'ports.log');
    writeFileSync(log, 'last run\n');
    writeFileSync(warnFileOf(log), 'last run\n');
    // A pid that has exited: a sampler started on macOS writes at most one sample and stops.
    startPortWatch(2 ** 22, log, 1);
    expect(readFileSync(log, 'utf8')).not.toContain('last run');
    expect(existsSync(warnFileOf(log))).toBe(false);
  });

  it.runIf(process.platform === 'darwin')("reads this machine's ports without sudo, this process among its own", async () => {
    const sample = await readSample(process.pid);
    expect(sample?.total).toBeGreaterThan(0);
    expect(sample?.ours).toBeGreaterThan(0);
    expect(sample?.ourTop).not.toMatch(/^top:/);
  });
});

describe('the command', () => {
  const main = join(import.meta.dirname, 'main.ts');
  const node = (...args: string[]) => spawnSync(process.execPath, [main, ...args], { encoding: 'utf8', timeout: 60_000 });

  it('refuses arguments it does not know, with its usage', () => {
    for (const args of [[], ['watch', 'not-a-pid', 'log'], ['note', '123'], ['note', 'log', 'x'], ['sample']]) {
      const result = node(...args);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('usage: main.ts watch <pid> <log-file>');
    }
  });

  it('prints nothing for a log with no samples', () => {
    const result = node('note', join(tmpdir(), 'no-such-ports.log'), String(process.pid));
    expect(result).toMatchObject({ status: 0, stdout: '' });
  });

  it.runIf(process.platform === 'darwin')('run writes one sample for a pid that has gone, and note reads it back as growth', () => {
    const log = join(mkdtempSync(join(tmpdir(), 'mach-ports-')), 'ports.log');
    expect(node('run', String(2 ** 22), log, '1').status).toBe(0);
    const samples = parseSamples(readFileSync(log, 'utf8'));
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ ours: 0, ourTop: '-' });
    expect(node('note', log, String(process.pid)).stdout).toMatch(/^\nMach ports over this run \(\d+ s, scripts\/mach-ports\): oahd [+−]/);
  });
});

describe('the gates', () => {
  const root = join(import.meta.dirname, '..', '..');
  const read = (file: string): string => readFileSync(join(root, file), 'utf8');

  it('check-local.sh watches itself into its log dir and prints the note, but not as the quick gate', () => {
    const script = read('scripts/check-local.sh');
    expect(script).toContain('[ -z "$quick" ] && node scripts/mach-ports/main.ts watch $$ "$log_dir/ports.log"');
    expect(script).toContain('[ -z "$quick" ] && node scripts/mach-ports/main.ts note "$log_dir/ports.log" $$');
  });

  it('check:pr watches itself into its log dir and prints the note, but not with --quick', () => {
    const main = read('scripts/check-pr/main.ts');
    expect(main).toContain("const portsLog = join(logDir, 'ports.log');");
    expect(main).toContain('if (!quick) startPortWatch(process.pid, portsLog);');
    expect(main).toContain('const ports = quick ? undefined : await readGrowthNote(portsLog, process.pid);');
  });
});
