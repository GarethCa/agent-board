// The robots on an agent's message box, one for each of its subagents: which stand there, for how long, and what each is
// drawn and described as. The window keeps its own copy of each, as one may stand past the 10 s the daemon tells of it.
import type { Subagent } from '@agent-board/daemon/protocol';
import type { CharacterPose } from '../board/character-figures';
import { LEAVE_MS, NEEDS_YOU, poseOf } from '../board/perch';
import { duration, toolKind } from './chat';

/** How long after the last key typed the row stays as it is. */
export const TYPING_MS = 1_500;
/** How long a finished one shows its tick before it leaves. */
export const TICK_MS = 5_000;
/** From one robot's left edge to the next one's, in px: its width and the gap (`.subagent-row`). */
const PITCH = 24;
const FEWEST = 2;
const MOST = 12;

/** One robot on the box. */
export interface Standing {
  /** What it is drawn as: held back from `latest` while the user types. */
  subagent: Subagent;
  latest: Subagent;
  /** When this window first knew it was over. */
  overAt?: number;
  /** When it began to fade. */
  leavingAt?: number;
}

/** What keeps the row as it is. */
interface Hold {
  /** The user is typing, or picking a skill: nobody comes, goes or changes, but to say it needs you. */
  still: boolean;
  /** The pointer is on the row, or a box is open: nobody goes. */
  held: boolean;
}

export const needsYou = ({ state, endedAt }: Pick<Subagent, 'state' | 'endedAt'>): boolean => endedAt === null && NEEDS_YOU.has(state);

/** Whether it ended by itself with nothing wrong, so shows its tick first. */
const finished = (subagent: Subagent) => subagent.endedAt !== null && subagent.state !== 'failed' && subagent.stopped !== true;
const leavesAt = (one: Standing) => (one.overAt === undefined ? undefined : one.overAt + (finished(one.latest) ? TICK_MS : 0));

/**
 * Who stands on the box at `now` (a clock that never goes back), given who did and the subagents the board lists: `before`
 * itself when nothing changed. A failed one stays while the board lists it, so until the user's next message. One already
 * over when it is first seen never comes.
 */
export function stand(before: readonly Standing[], listed: readonly Subagent[], now: number, { still, held }: Hold): readonly Standing[] {
  const byId = new Map(listed.map((subagent) => [subagent.id, subagent]));
  const next = before.flatMap((one): Standing[] => {
    const told = byId.get(one.latest.id);
    const latest = told ?? one.latest;
    const subagent = still && !needsYou(latest) && !needsYou(one.subagent) ? one.subagent : latest;
    // One started again, by a message, stays.
    if (told !== undefined && (told.endedAt === null || told.state === 'failed')) return [{ subagent, latest }];
    const overAt = one.overAt ?? now;
    const due = !still && !held && now >= leavesAt({ ...one, latest, overAt })!;
    const leavingAt = one.leavingAt ?? (due ? now : undefined);
    if (leavingAt !== undefined && now - leavingAt >= LEAVE_MS) return [];
    return [{ subagent, latest, overAt, ...(leavingAt !== undefined && { leavingAt }) }];
  });
  const known = new Set(before.map((one) => one.latest.id));
  for (const subagent of listed) {
    const over = subagent.endedAt !== null && subagent.state !== 'failed';
    if (known.has(subagent.id) || over || (still && !needsYou(subagent))) continue;
    // In the order they started, wherever the ones kept back while the user typed belong.
    const after = next.findIndex((one) => one.latest.startedAt > subagent.startedAt);
    next.splice(after === -1 ? next.length : after, 0, { subagent, latest: subagent });
  }
  const same = next.length === before.length && next.every((one, at) => sameStanding(one, before[at]!));
  return same ? before : next;
}

const sameStanding = (one: Standing, other: Standing) =>
  one.subagent === other.subagent && one.latest === other.latest && one.overAt === other.overAt && one.leavingAt === other.leavingAt;

/** When the row next changes by itself, if it does: one begins to leave, or is gone. */
function nextChange(standing: readonly Standing[], { still, held }: Hold): number | undefined {
  const times = standing.flatMap((one) => {
    if (one.leavingAt !== undefined) return [one.leavingAt + LEAVE_MS];
    return one.overAt === undefined || still || held ? [] : [leavesAt(one)!];
  });
  return times.length === 0 ? undefined : Math.min(...times);
}

/** What a row shows now. */
interface RowNow {
  standing: readonly Standing[];
  still: boolean;
}

/** Follows one agent's subagents for a row, with timers of its own until it is stopped. */
export function followRow() {
  let row: RowNow = { standing: [], still: false };
  let listed: readonly Subagent[] = [];
  let typedAt: number | undefined;
  let listOpen = false;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const look = () => {
    clearTimeout(timer);
    // Not the wall clock, which can be set back.
    const now = performance.now();
    if (typedAt !== undefined && now - typedAt >= TYPING_MS) typedAt = undefined;
    const hold = { still: listOpen || typedAt !== undefined, held };
    const standing = stand(row.standing, listed, now, hold);
    if (standing !== row.standing || hold.still !== row.still) {
      row = { standing, still: hold.still };
      for (const listener of listeners) listener();
    }
    const at = Math.min(nextChange(standing, hold) ?? Infinity, typedAt === undefined ? Infinity : typedAt + TYPING_MS);
    // Set again by every look, as a timer can fire a little early.
    if (at !== Infinity) timer = setTimeout(look, Math.max(1, at - now));
  };
  return {
    get: () => row,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    list(subagents: readonly Subagent[]) {
      listed = subagents;
      look();
    },
    /** A key changed the message; one sent, which empties the box, is typing over. */
    typed(text: string) {
      typedAt = text === '' ? undefined : performance.now();
      look();
    },
    skills(open: boolean) {
      listOpen = open;
      look();
    },
    hold(on: boolean) {
      held = on;
      look();
    },
    stop: () => clearTimeout(timer),
  };
}

/** The most places a box `width` px wide has: up to half of it. */
export const placesIn = (width: number): number => Math.max(FEWEST, Math.min(MOST, Math.floor(width / 2 / PITCH)));

/** All of them as their list has them: those that need you first, then in the order they started, without any on its way out. */
export function listed(standing: readonly Standing[]): Subagent[] {
  const all = standing.filter((one) => one.leavingAt === undefined).map((one) => one.latest);
  return [...all.filter(needsYou), ...all.filter((subagent) => !needsYou(subagent))];
}

/**
 * Who gets a place of `most`, in the order they started, and who is behind the "+N", which takes the last one: those that
 * need you come first, after the ones with the keyboard and the pointer (`focused`, `pointed`) and the one whose box is
 * `open`, which must not go from under them.
 */
export function places(standing: readonly Standing[], most: number, { focused, pointed, open }: Pick<Reach, 'focused' | 'pointed'> & { open?: string | undefined } = {}): { shown: readonly Standing[]; hidden: readonly Standing[] } {
  if (standing.length <= most) return { shown: standing, hidden: [] };
  const rank = (one: Standing) => (one.latest.id === focused || one.latest.id === open ? 0 : one.latest.id === pointed ? 1 : needsYou(one.subagent) ? 2 : 3);
  const placed = new Set([...standing].sort((a, b) => rank(a) - rank(b)).slice(0, most - 1));
  return { shown: standing.filter((one) => placed.has(one)), hidden: standing.filter((one) => !placed.has(one)) };
}

/** What the user has on the row: the pointer over it, and the ids of the robot it rests on and the one with the keyboard. */
export interface Reach {
  over: boolean;
  pointed?: string | undefined;
  focused?: string | undefined;
}

/**
 * What of `reach` is still so with only `there` on the row, and whether it holds the row as it is. A robot taken away
 * says nothing of the pointer or the keyboard leaving it, and would hold the row for good.
 */
export function reachOf({ over, pointed, focused }: Reach, there: readonly string[]): Reach & { held: boolean } {
  const still = (id: string | undefined) => (id !== undefined && there.includes(id) ? id : undefined);
  return { over, pointed: still(pointed), focused: still(focused), held: over || still(focused) !== undefined };
}

/** What to call it: its task, else its type. */
export const nameOf = ({ description, type }: Pick<Subagent, 'description' | 'type'>): string => description ?? type;

/** How long it has worked, or did, as the chat says a time; whole seconds, as it ticks each second. */
export function timeOf({ startedAt, endedAt }: Pick<Subagent, 'startedAt' | 'endedAt'>, now: number): string {
  const ms = Math.max(0, (endedAt === null ? now : Date.parse(endedAt)) - Date.parse(startedAt));
  return ms < 10_000 ? `${Math.floor(ms / 1_000)}s` : duration(ms);
}

/** A command that runs tests. */
const TESTS = /\b(vitest|jest|pytest|playwright|rspec|(npm|pnpm|yarn|bun|deno|cargo|go|swift|make|mix|dotnet)( run)? test\w*)\b/;

/** The robot's pose, and what it holds where that isn't its pose's own. */
export function robotPose({ subagent, leavingAt }: Pick<Standing, 'subagent' | 'leavingAt'>): { pose: CharacterPose; prop?: 'magnifier' } {
  const { state, doing, endedAt, stopped } = subagent;
  if (stopped) return { pose: 'idle' };
  if (endedAt !== null) return { pose: leavingAt === undefined ? state : poseOf(subagent) };
  if (state === 'failed' || state === 'rate-limited' || needsYou(subagent)) return { pose: state };
  // Codex says no more than that it works.
  if (doing === undefined) return { pose: 'thinking' };
  switch (toolKind(doing.tool)) {
    case 'read':
      return { pose: 'reading' };
    case 'search':
    case 'web':
      return { pose: 'reading', prop: 'magnifier' };
    case 'edit':
    case 'write':
      return { pose: 'writing' };
    case 'subagent':
      return { pose: 'thinking' };
    case 'shell':
      return { pose: TESTS.test(doing.detail ?? '') ? 'testing' : 'running' };
    default:
      return { pose: 'running' };
  }
}

/** What it is doing, in a few words. */
export function robotWords(subagent: Subagent): string {
  const { state, doing, endedAt, stopped } = subagent;
  if (stopped) return 'Stopped';
  if (state === 'failed') return 'Failed';
  if (endedAt !== null) return 'Done';
  if (state === 'rate-limited') return 'Waiting for its usage limit';
  if (needsYou(subagent)) return doing === undefined ? 'Needs you' : `Needs you: ${toolWords(doing.tool, doing.detail)[1]}`;
  return doing === undefined ? 'Working' : toolWords(doing.tool, doing.detail)[0];
}

/** A tool call as it goes on ("Reading api.ts"), and as it is asked for ("read api.ts"). */
function toolWords(tool: string, detail: string | undefined): [going: string, asked: string] {
  switch (toolKind(tool)) {
    case 'read':
      return [`Reading ${detail ?? 'a file'}`, `read ${detail ?? 'a file'}`];
    case 'edit':
      return [`Editing ${detail ?? 'a file'}`, `edit ${detail ?? 'a file'}`];
    case 'write':
      return [`Writing ${detail ?? 'a file'}`, `write ${detail ?? 'a file'}`];
    case 'shell':
      return [`Running ${detail ?? 'a command'}`, `run ${detail ?? 'a command'}`];
    case 'search':
      return [`Searching for ${detail ?? 'something'}`, `search for ${detail ?? 'something'}`];
    case 'web':
      return tool === 'WebFetch' ? [`Reading ${detail ?? 'a web page'}`, `read ${detail ?? 'a web page'}`] : [`Searching the web for ${detail ?? 'something'}`, `search the web for ${detail ?? 'something'}`];
    case 'subagent':
      return [`Waiting for ${detail ?? 'its subagent'}`, `start ${detail ?? 'a subagent'}`];
    default: {
      // An MCP tool by its own name, without its server's.
      const name = tool.startsWith('mcp__') ? tool.split('__').slice(2).join('__') || tool : tool;
      const what = detail === undefined ? name : `${name}: ${detail}`;
      return [`Using ${what}`, `use ${what}`];
    }
  }
}
