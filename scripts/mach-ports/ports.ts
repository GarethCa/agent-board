/**
 * Mach port growth during a gate, on a Mac. Every process holds Mach ports, and a few system daemons keep more of them
 * the more programs start. oahd, Rosetta's translation daemon, keeps about one for each program started under Rosetta,
 * and ecosystemanalyticsd, which oahd reports each of those starts to, grows with it. A machine that runs out of IPC
 * vouchers this way panics ("Some process is leaking vouchers"), naming whichever task asked for the next one.
 *
 * The gate samples the port counts of those daemons, of all processes, and of its own processes every quarter minute
 * into a log (`watchPorts`), and prints the growth beside its table (`growthNote`). Once oahd has risen by `OAHD_WARN`
 * the sampler writes the warning beside the log at once (`<log>.warn`), since a panic would come before the table.
 * `top` is setuid root on macOS, so it reads every process's port count without sudo. Does nothing elsewhere.
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The system daemons whose ports the log follows, by process name. */
const WATCHED = ['oahd', 'ecosystemanalyticsd', 'ecosystemd'] as const;
type Watched = (typeof WATCHED)[number];

/** oahd's growth over a run past which the note warns: about this many programs started under Rosetta. */
export const OAHD_WARN = 1000;

/** How long `top` takes to read every process, with room for a loaded machine. */
const TOP_TIMEOUT_MS = 20_000;

/** `top` shows at most this much of a command's name. */
const TOP_NAME_CHARS = 16;

export interface TopRow {
  pid: number;
  ppid: number;
  ports: number;
  /** The name as `top` shows it: cut to 16 characters. */
  command: string;
}

export interface Sample {
  at: Date;
  /** Ports of every process `top` listed. */
  total: number;
  /** Each watched daemon's ports; absent when it isn't running. */
  watched: Partial<Record<Watched, number>>;
  /** Ports of the root process and everything under it. */
  ours: number;
  /** The process under the root with the most ports, `name:ports`; '-' when the root has gone. */
  ourTop: string;
}

const TABLE_HEADER = /^PID\s+PPID\s+#PORTS\s+COMMAND/;
// `top` marks some pids with `*`, and a count that changed since its last sample with `+` or `-`.
const ROW = /^\s*(\d+)\*?\s+(\d+)\s+(\d+)[+-]?\s+(.*?)\s*$/;

/** The process rows of `top -l 1 -stats pid,ppid,ports,command` output. */
export function parseTop(text: string): TopRow[] {
  const rows: TopRow[] = [];
  let inTable = false;
  for (const line of text.split('\n')) {
    if (!inTable) {
      inTable = TABLE_HEADER.test(line);
      continue;
    }
    const match = ROW.exec(line);
    if (match !== null) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), ports: Number(match[3]), command: match[4]! });
  }
  return rows;
}

/**
 * The sample `rows` make, with `root`'s own processes being it and everything started under it, except the processes
 * in `skip` and everything under them: the sampler and its `top`, which are no part of what it measures.
 */
export function sampleOf(rows: readonly TopRow[], root: number, at: Date, skip: readonly number[] = []): Sample {
  const children = new Map<number, TopRow[]>();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  const ourRows: TopRow[] = [];
  const queue = rows.filter((row) => row.pid === root && !skip.includes(row.pid));
  for (let row = queue.shift(); row !== undefined; row = queue.shift()) {
    ourRows.push(row);
    // pid 0 is its own parent in `top`: never walk into a loop.
    queue.push(...(children.get(row.pid) ?? []).filter((child) => child.pid !== row.pid && !skip.includes(child.pid)));
  }
  const watched: Sample['watched'] = {};
  for (const name of WATCHED) {
    const row = rows.find((r) => r.command === name.slice(0, TOP_NAME_CHARS));
    if (row !== undefined) watched[name] = row.ports;
  }
  const top = ourRows.reduce<TopRow | undefined>((best, row) => (best === undefined || row.ports > best.ports ? row : best), undefined);
  return {
    at,
    total: rows.reduce((sum, row) => sum + row.ports, 0),
    watched,
    ours: ourRows.reduce((sum, row) => sum + row.ports, 0),
    ourTop: top === undefined ? '-' : `${top.command.replaceAll(/\s/g, '_')}:${top.ports}`,
  };
}

/** One line of the log: the time, then `key=value` pairs. */
export function formatSample(sample: Sample): string {
  const watched = WATCHED.map((name) => `${name}=${sample.watched[name] ?? '-'}`);
  return [sample.at.toISOString(), `total=${sample.total}`, ...watched, `ours=${sample.ours}`, `our-top=${sample.ourTop}`].join(' ');
}

/** The samples in a log `formatSample` wrote, skipping any line it didn't. */
export function parseSamples(log: string): Sample[] {
  const samples: Sample[] = [];
  for (const line of log.split('\n')) {
    const [time, ...pairs] = line.trim().split(' ');
    const at = new Date(time ?? '');
    if (Number.isNaN(at.getTime())) continue;
    const fields = new Map(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
    const count = (key: string): number | undefined => (/^\d+$/.test(fields.get(key) ?? '') ? Number(fields.get(key)) : undefined);
    const total = count('total');
    if (total === undefined) continue;
    const watched: Sample['watched'] = {};
    for (const name of WATCHED) {
      const ports = count(name);
      if (ports !== undefined) watched[name] = ports;
    }
    samples.push({ at, total, watched, ours: count('ours') ?? 0, ourTop: fields.get('our-top') ?? '-' });
  }
  return samples;
}

const plural = (n: number, word: string): string => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;
const signed = (n: number): string => `${n >= 0 ? '+' : '−'}${Math.abs(n).toLocaleString('en-GB')}`;

/**
 * The note on port growth between the first and last of `samples`, or undefined with fewer than two. oahd drains its
 * ports once programs stop starting under Rosetta, so its peak counts too, and the note warns when that peak is
 * `OAHD_WARN` or more above the start: the run started about that many programs under Rosetta.
 */
export function growthNote(samples: readonly Sample[]): string | undefined {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined || samples.length < 2) return undefined;
  const seconds = Math.max(1, Math.round((last.at.getTime() - first.at.getTime()) / 1000));
  const peakOf = (name: Watched): number => Math.max(...samples.map((sample) => sample.watched[name] ?? 0));
  const daemons = WATCHED.flatMap((name) => {
    const from = first.watched[name];
    const to = last.watched[name];
    if (from === undefined || to === undefined) return [];
    const peak = peakOf(name);
    return [`${name} ${signed(to - from)} to ${to.toLocaleString('en-GB')}${peak > to && peak > from ? ` (peak ${signed(peak - from)})` : ''}`];
  });
  const ours = samples.reduce((best, sample) => (sample.ours > best.ours ? sample : best), first);
  const length = seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`;
  const lines = [
    `Mach ports over this run (${length}, scripts/mach-ports): ${[...daemons, `all processes ${signed(last.total - first.total)}`].join('; ')}. ` +
      `This run's own processes peaked at ${plural(ours.ours, 'port')}${ours.ourTop === '-' ? '' : ` (most: ${ours.ourTop.replace(':', ', ')})`}.`,
  ];
  const warning = rosettaWarning(samples);
  if (warning !== undefined) lines.push(warning);
  return lines.join('\n');
}

/** How far oahd has risen above the first sample at its highest, or 0 when it wasn't running at the start. */
const oahdRise = (samples: readonly Sample[]): number => {
  const from = samples[0]?.watched.oahd;
  return from === undefined ? 0 : Math.max(...samples.map((sample) => sample.watched.oahd ?? 0)) - from;
};

/** The warning once oahd has risen by `OAHD_WARN` or more over `samples`; undefined before. */
function rosettaWarning(samples: readonly Sample[]): string | undefined {
  const rise = oahdRise(samples);
  if (rise < OAHD_WARN) return undefined;
  return (
    `oahd, Rosetta's translation daemon, rose by ${plural(rise, 'port')} during this run: about one for each program ` +
    'started under Rosetta anywhere on this machine, by this run or any other. Ports it keeps can run the machine out of ' +
    'IPC vouchers, and that is a kernel panic. An Intel-only tool early on PATH (an Intel Homebrew git, which unit tests ' +
    'start hundreds of times) is the usual source: find which processes run translated (`sysctl.proc_translated` is 1 ' +
    'for them), put a native tool first on PATH where they start, and run them under `arch -arm64`.'
  );
}

/**
 * A sample of this machine now, `root`'s processes as its own but for `skip` (see `sampleOf`) and the `top` it runs;
 * undefined off macOS or when `top` fails.
 */
export function readSample(root: number, skip: readonly number[] = []): Promise<Sample | undefined> {
  if (process.platform !== 'darwin') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const top = execFile('/usr/bin/top', ['-l', '1', '-stats', 'pid,ppid,ports,command'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: TOP_TIMEOUT_MS }, (error, stdout) => {
      const rows = error === null ? parseTop(stdout) : [];
      resolve(rows.length === 0 ? undefined : sampleOf(rows, root, new Date(), [...skip, ...(top.pid === undefined ? [] : [top.pid])]));
    });
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive, but someone else's.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface WatchDeps {
  alive: (pid: number) => boolean;
  sample: (root: number) => Promise<Sample | undefined>;
  write: (line: string) => void;
  /** Called once, the moment the samples so far call for `rosettaWarning`. */
  warn: (warning: string) => void;
  wait: (ms: number) => Promise<void>;
}

/** Writes a sample every `everySeconds` while `root` runs, and one more once it has gone; warns once, as soon as it should. */
export async function watchPorts(root: number, everySeconds: number, deps: WatchDeps): Promise<void> {
  const samples: Sample[] = [];
  let warned = false;
  for (;;) {
    const running = deps.alive(root);
    const sample = await deps.sample(root);
    if (sample !== undefined) {
      deps.write(formatSample(sample));
      samples.push(sample);
      const warning = warned ? undefined : rosettaWarning(samples);
      if (warning !== undefined) {
        warned = true;
        deps.warn(warning);
      }
    }
    if (!running) return;
    await deps.wait(everySeconds * 1000);
  }
}

/** Where the sampler for `logFile` writes its warning mid-run. */
export const warnFileOf = (logFile: string): string => `${logFile}.warn`;

/**
 * Samples into `logFile` (appending), or to stdout for '-', until `root` exits. The warning goes to `warnFileOf(logFile)`
 * (stderr for '-'). The sampler leaves itself out of `root`'s processes: started by check-pr, it is one of them.
 */
export function watchInto(root: number, logFile: string, everySeconds: number): Promise<void> {
  const toStdout = logFile === '-';
  return watchPorts(root, everySeconds, {
    alive: isAlive,
    sample: (pid) => readSample(pid, [process.pid]),
    write: toStdout ? (line) => console.log(line) : (line) => appendFileSync(logFile, `${line}\n`),
    warn: toStdout ? (warning) => console.error(warning) : (warning) => writeFileSync(warnFileOf(logFile), `${new Date().toISOString()} ${warning}\n`),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
}

/**
 * Starts a sampler in the background that logs into `logFile` until `root` exits, and returns at once. It empties the
 * log and drops its warning first: a reused log dir holds the last run's, which would count as this run's. Starts
 * nothing off macOS.
 */
export function startPortWatch(root: number, logFile: string, everySeconds = 15): void {
  writeFileSync(logFile, '');
  rmSync(warnFileOf(logFile), { force: true });
  if (process.platform !== 'darwin') return;
  const child = spawn(process.execPath, [join(import.meta.dirname, 'main.ts'), 'run', String(root), logFile, String(everySeconds)], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

/** The growth note for the log at `logFile`, with a fresh sample of `root` as its end; undefined without one. */
export async function readGrowthNote(logFile: string, root: number): Promise<string | undefined> {
  let log: string;
  try {
    log = readFileSync(logFile, 'utf8');
  } catch {
    return undefined;
  }
  const now = await readSample(root);
  return growthNote([...parseSamples(log), ...(now === undefined ? [] : [now])]);
}
