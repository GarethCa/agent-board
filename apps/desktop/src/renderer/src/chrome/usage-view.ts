// The toolbar's usage pill: what it shows of the newest plan usage readings. Pure, so the wording is unit-tested.
import { HARNESS_LABELS, SEVEN_DAY_MINUTES, USAGE_STALE_MS, usageWindowLength, type Harness, type HarnessUsage, type HarnessUsageWindow, type UsageReading } from '@agent-board/daemon/protocol';
import { shortWhen } from '../when';

/** At this much of a window its figure draws attention to itself. */
const HOT_PERCENT = 80;

export interface UsageMeterWindow {
  /** `5h`, `7d`, `30d`. */
  short: string;
  /** `5-hour window`. */
  label: string;
  /** The toolbar popover's name for it: `5-hour`, `Weekly`, `30-day`. */
  name: string;
  /** The toolbar island's name for it in the figures: `5h`, `wk`, `30d`. */
  figure: string;
  used: number;
  left: number;
  /** `resets 14:00`, or empty when the reading didn't say. */
  resets: string;
  /** `refills 14:00`, as the toolbar's popover words it; empty when the reading didn't say. */
  refills: string;
  /** `14:00`, when a full window resets, for its figure; empty when the reading didn't say, or another full one of its harness's resets later. */
  fullUntil: string;
  /** Nearly used up by a reading that isn't stale, or full. */
  hot: boolean;
  /**
   * Used up, by a reading that isn't stale or until the window resets, as agents at their limit send no newer reading:
   * its figure says `full`, not its percentage.
   */
  full: boolean;
  /** Another of its harness's windows is fuller, so this one gives way first where there is little room. */
  lesser: boolean;
  /** The fullest of every harness's, when it is hot: the one figure a board too narrow for the rest still shows. */
  hottest: boolean;
}

/** One harness's meter. */
export interface UsageMeter {
  harness: Harness;
  /** `Claude`, `Codex`: set only with another meter beside it, as a board with one shows it by itself. */
  name?: string;
  windows: UsageMeterWindow[];
  stale: boolean;
  hot: boolean;
  full: boolean;
  /** How old the reading is, as the hover detail's last line says it. */
  fresh: string;
}

/** Minutes, or hours and minutes, in words: `1 min`, `2 h 5 min`. */
function age(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** When a window resets: a weekday and time within the week, as `shortWhen` has it, and a date past that: "19 Nov 14:00". */
function resetWhen(iso: string, now: number): string {
  if (Date.parse(iso) - now <= SEVEN_DAY_MINUTES * 60_000) return shortWhen(iso);
  const date = new Date(iso);
  return `${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

/** What the pill shows of `reading` at `now`: a meter per harness with one, Claude's first; none before any reading. */
export function usageMeters(reading: UsageReading, now: number, when: (iso: string) => string = (iso) => resetWhen(iso, now)): UsageMeter[] {
  const shown = reading.harnesses.filter(({ windows }) => windows.length > 0);
  const meters = shown.map((usage) => usageMeter(usage, shown.length > 1 ? HARNESS_LABELS[usage.harness] : undefined, now, when));
  // By the readings' own figures: 99.6% and 100% both round to 100.
  const hot = shown.flatMap(({ windows }, at) => windows.map((read, index) => ({ read, window: meters[at]!.windows[index]! }))).filter(({ window }) => window.hot);
  if (hot.length > 0) hot.reduce((most, each) => (fuller(each.read, most.read) ? each : most)).window.hottest = true;
  return meters;
}

function usageMeter(usage: HarnessUsage, name: string | undefined, now: number, when: (iso: string) => string): UsageMeter {
  const old = now - Date.parse(usage.readAt);
  const ago = age(old);
  // Stale by the daemon's word, or by the clock, should no word come.
  const stale = usage.stale || old > USAGE_STALE_MS;
  const fullest = usage.windows.reduce((most, each) => (fuller(each, most) ? each : most));
  const windows = usage.windows.map((window) => meterWindow(window, { stale, lesser: window !== fullest }, now, when));
  // A window the newest reading left out is older than it.
  const older = usage.windows.flatMap(({ readAt }, index) => (readAt === undefined ? [] : [`, ${windows[index]!.name} ${age(now - Date.parse(readAt))} ago`])).join('');
  return {
    harness: usage.harness,
    ...(name === undefined ? {} : { name }),
    windows,
    stale,
    hot: windows.some((window) => window.hot),
    full: windows.some((window) => window.full),
    fresh: stale ? `Stale: last read ${ago} ago${older}. Updates when ${name === undefined ? 'an' : `a ${name}`} agent runs.` : `Read ${ago} ago${older}`,
  };
}

/** Whether `a` is the one to show of the two: the more used, or of two as used, the one that resets later. */
function fuller(a: HarnessUsageWindow, b: HarnessUsageWindow): boolean {
  if (a.usedPercent !== b.usedPercent) return a.usedPercent > b.usedPercent;
  return a.resetsAt !== null && b.resetsAt !== null && Date.parse(a.resetsAt) > Date.parse(b.resetsAt);
}

function meterWindow(
  { minutes, usedPercent, remainingPercent, resetsAt }: HarnessUsageWindow,
  { stale, lesser }: { stale: boolean; lesser: boolean },
  now: number,
  when: (iso: string) => string,
): UsageMeterWindow {
  const full = usedPercent >= 100 && (!stale || (resetsAt !== null && Date.parse(resetsAt) > now));
  const { count, unit } = usageWindowLength(minutes);
  const short = `${count}${unit[0]}`;
  const week = usageWindowLength(SEVEN_DAY_MINUTES);
  const weekly = unit === week.unit && count === week.count;
  return {
    short,
    label: `${count}-${unit} window`,
    name: weekly ? 'Weekly' : `${count}-${unit}`,
    figure: weekly ? 'wk' : short,
    used: Math.round(usedPercent),
    left: Math.round(remainingPercent),
    resets: resetsAt === null ? '' : `resets ${when(resetsAt)}`,
    refills: resetsAt === null ? '' : `refills ${when(resetsAt)}`,
    fullUntil: !full || lesser || resetsAt === null ? '' : when(resetsAt),
    hot: full || (!stale && Math.round(usedPercent) >= HOT_PERCENT),
    full,
    lesser,
    hottest: false,
  };
}

/** How much of a window is used, in words: `86%`, or `full, resets 14:00`. */
function usageWords({ used, full, fullUntil }: UsageMeterWindow): string {
  if (!full) return `${used}%`;
  return fullUntil === '' ? 'full' : `full, resets ${fullUntil}`;
}

/** The toolbar island's figures in words: each window's figure name and use, `5h 86% · wk 41%`, after its harness's name if it has one. */
export function usageIslandText({ name, windows }: UsageMeter): string {
  const figures = windows.map((each) => `${each.figure} ${usageWords(each)}`).join(' · ');
  return name === undefined ? figures : `${name} ${figures}`;
}

/** The pill's words for a screen reader: each harness's windows, and whether its reading is stale. */
export function usagePillLabel(meters: readonly UsageMeter[]): string {
  const each = meters.map(({ name, windows, stale }) => `${name === undefined ? '' : `${name} `}${windows.map((window) => `${window.label} ${usageWords(window)}`).join(', ')}${stale ? ', stale' : ''}`);
  return `Plan usage: ${each.join('; ')}`;
}
