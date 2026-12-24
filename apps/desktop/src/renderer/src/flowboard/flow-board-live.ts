// What a flow board says of a step that is stuck, and of the items held for your approval: the words, the ways out, which
// step shows which item, and how much room that takes. Pure, so it is unit-tested; LiveNotes draws it.
import { MAX_INTAKE_LIVE_HELD, needsYouKind, type Agent, type IntakeFlowLive, type IntakeGraph, type IntakeHeldWay, type IntakeItemSummary, type IntakeLimitState, type IntakeLiveItem, type IntakeStuckNode } from '@agent-board/daemon/protocol';
import type { FlowWorld } from './flow-board-destinations';
import { noteHeight, smallLines } from './flow-board-layout';
import { changeStep, durationWords } from './sheets/sheet-edits';

/** A limit's counts, each by its name in its config. */
export type Cap = 'atATime' | 'perHour' | 'perDay';

/** One way to get a stuck step going, as a button. */
export type WayOut = { label: string } & (
  | { does: 'link'; url: string }
  | { does: 'board'; boardId: string }
  | { does: 'raise'; cap: Cap; to: number }
  /** The guide asks for the step's one setting. */
  | { does: 'guide' }
  /** The step's sheet. */
  | { does: 'open' }
  /** Where the trackers are connected. */
  | { does: 'connect' }
);

/** A stuck step's callout. */
export interface StuckNote {
  title: string;
  why: string;
  ways: WayOut[];
}

/** What a callout is worded from. */
export interface StuckSeen {
  /** The limit it is about, if it is a limit's and it is read. */
  limit: IntakeLimitState | undefined;
  world: Pick<FlowWorld, 'agents' | 'zones' | 'shows'>;
  canEdit: boolean;
  canConnect: boolean;
  now: number;
  /** How many items wait to go there, when its destination is gone. */
  waiting?: number;
}

/** A reason the daemon gave, with a capital. */
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
/** The same as a sentence. */
const sentence = (text: string): string => `${capital(text)}${/[.!?…]$/.test(text) ? '' : '.'}`;

/** All `count` of something, as a person would say it. */
const allOf = (count: number): string => (count === 1 ? 'the only one' : count === 2 ? 'both' : `all ${count}`);

/** The cap that keeps a limit full: the one the daemon names. */
function fullCap({ config, slots, lastHour, lastDay }: IntakeLimitState): { cap: Cap; at: number; words: string } | null {
  if (config.atATime !== undefined && slots.length >= config.atATime) return { cap: 'atATime', at: config.atATime, words: config.atATime === 1 ? 'the only slot is full' : `${allOf(config.atATime)} slots full` };
  if (config.perHour !== undefined && lastHour >= config.perHour) return { cap: 'perHour', at: config.perHour, words: `${allOf(config.perHour)} for the hour used` };
  if (config.perDay !== undefined && lastDay >= config.perDay) return { cap: 'perDay', at: config.perDay, words: `${allOf(config.perDay)} for the day used` };
  return null;
}

/** An agent's pull request still open, on its own branch or one it pushed to. */
const openPullRequest = (agent: Agent) => [...agent.pullRequests, ...agent.pushedPullRequests, ...agent.recordedPullRequests].find(({ state }) => state === 'open' || state === 'draft');

/** The slot most worth freeing, and how: one whose agent needs you, else one with a pull request open, else any with an agent. */
function slotToFree({ slots }: IntakeLimitState, { agents, zones, shows }: StuckSeen['world']): { text: string; way: WayOut } | null {
  const held = slots.flatMap((slot) => {
    const agent = agents.find((each) => each.sessionId === slot.agent);
    if (agent === undefined) return [];
    return [{ title: slot.title, agent, needs: needsYouKind(agent, shows) !== null, pullRequest: openPullRequest(agent) }];
  });
  const slot = held.find(({ needs }) => needs) ?? held.find(({ pullRequest }) => pullRequest !== undefined) ?? held[0];
  if (slot === undefined) return null;
  const { title, agent, needs, pullRequest } = slot;
  const way: WayOut =
    !needs && pullRequest !== undefined
      ? { does: 'link', label: `Open PR #${pullRequest.number}`, url: pullRequest.url }
      : { does: 'board', label: 'Go to its agent', boardId: zones.find((zone) => zone.id === agent.zoneId)?.boardId ?? agent.boardId };
  return { text: `One slot is ${title}${needs ? ', whose agent needs you' : ''}.`, way };
}

/** What stuck step `stuck` says, and the ways out of it: those that change the flow only while it can be edited. */
export function stuckNote({ kind, why, since }: IntakeStuckNode, { limit, world, canEdit, canConnect, now, waiting = 0 }: StuckSeen): StuckNote {
  const stuck = (what: string) => `Stuck ${durationWords(since, now)}: ${what}`;
  if (kind === 'destinationGone') {
    const follows = waiting === 0 ? '' : ` ${waiting === 1 ? '1 item waits' : `${waiting} items wait`} here until ${canEdit ? 'you pick' : 'it has'} a new place.`;
    return { title: stuck('nowhere to go'), why: `${sentence(why)}${follows}`, ways: canEdit ? [{ does: 'guide', label: 'Pick where it goes' }] : [] };
  }
  if (kind === 'sourceFailing') return { title: stuck('it can’t read'), why: sentence(why), ways: canConnect ? [{ does: 'connect', label: 'Check its connection' }] : [] };
  if (kind === 'timingOut') return { title: stuck('it keeps running out of time'), why: sentence(why), ways: canEdit ? [{ does: 'open', label: 'Open the step' }] : [] };
  const full = limit === undefined ? null : fullCap(limit);
  if (limit === undefined || full === null) return { title: stuck('its limit is full'), why: sentence(why), ways: [] };
  // Only a count at a time frees a slot: an hour's or a day's comes back by itself.
  const slot = full.cap === 'atATime' ? slotToFree(limit, world) : null;
  return {
    title: stuck(full.words),
    why: [slot?.text, `${limit.waiting.length} waiting.`].filter(Boolean).join(' '),
    ways: [...(slot === null ? [] : [slot.way]), ...(canEdit ? [{ does: 'raise', label: `Raise the cap to ${full.at + 1}`, cap: full.cap, to: full.at + 1 } as const] : [])],
  };
}

export const stuckNoteHeight = ({ title, why, ways }: StuckNote): number => noteHeight(title, why, ways.length);

/** `graph` with limit `id`'s `cap` raised to `to`; null when it is as high already, or gone. */
export const raiseCap = (graph: IntakeGraph, id: string, cap: Cap, to: number): IntakeGraph | null =>
  changeStep(graph, id, (config) => (typeof config[cap] === 'number' && config[cap] < to ? { ...config, [cap]: to } : null));

/**
 * The step that lists an item held after it stopped at step `stoppedAt`: the Your OK it was sent to, else the flow's
 * first Your OK, else the step it stopped at. Undefined in a flow with no Your OK when that step is gone or not read.
 */
export function heldStep<Step extends { id: string; kind: string }>(nodes: readonly Step[], stoppedAt: string | null | undefined): Step | undefined {
  const at = nodes.find(({ id }) => id === stoppedAt);
  return at?.kind === 'hold' ? at : (nodes.find(({ kind }) => kind === 'hold') ?? at);
}

/** Which step lists which of a flow's held items, the longest waiting first. `stopped` is where each stopped, by item id. */
export function heldRows(nodes: readonly { id: string; kind: string }[], newestFirst: readonly IntakeItemSummary[], stopped: ReadonlyMap<string, string | null>): Map<string, IntakeItemSummary[]> {
  const rows = new Map<string, IntakeItemSummary[]>();
  for (const item of newestFirst.toReversed()) {
    const step = heldStep(nodes, stopped.get(item.id))?.id;
    if (step === undefined) continue;
    rows.set(step, [...(rows.get(step) ?? []), item]);
  }
  return rows;
}

/** The most held items a step shows; the rest are counted under them. */
export const MOST_ROWS = 3;
export const HELD_WIDTH = 320;

/** What the button beside a held item's Drop does: OK sends it `on` or runs it `again`, Done marks it `done`. */
export interface HeldLet {
  does: IntakeHeldWay['does'];
  /** Where it goes, or why it can't yet, in the button's tooltip. */
  tells: string;
  /** Its flow is paused, so nothing in it goes on. */
  paused: boolean;
  /** Since when it was held and its flow's version, as shown: the daemon refuses a press on anything newer. */
  heldAt: string;
  version: number;
}

/** An item under a step: what it is, why it stopped, and how it may be let go; null with only Drop to press. */
export interface LiveRow {
  itemId: string;
  title: string;
  /** Null where the callout over it says why already. */
  why: string | null;
  let: HeldLet | null;
}

/** Whether `flow` holds more items than its live state lists: the longest held are then not in it. */
export const holdsMoreThanListed = (flow: Pick<IntakeFlowLive, 'heldCount' | 'items'> | undefined): boolean =>
  flow !== undefined && flow.heldCount > flow.items.filter(({ place }) => place === 'held').length;

/**
 * The row of held item `item`, as the flow's live state `live` has it. One not in it can't be let go: for a
 * moment, until it comes, or as the flow holds more than are listed (`tooMany`), which its row says. Nor does one of a
 * `paused` flow go on, though it may be marked done.
 */
export function heldRow({ id, title, reason }: IntakeItemSummary, live: IntakeLiveItem | undefined, nameOf: (stepId: string) => string, { tooMany = false, paused = false } = {}): LiveRow {
  // With no reason from the daemon, the flow sent it to its Your OK.
  const asks = live?.way?.does === 'done' ? 'No single way on from here. Done closes it.' : 'The flow asks for your approval';
  const row = { itemId: id, title, why: reason === null || reason === '' ? asks : capital(reason) };
  if (live === undefined && tooMany) return { ...row, why: `OK is off while more than ${MAX_INTAKE_LIVE_HELD} items wait. ${row.why}`, let: null };
  if (live?.way === undefined || live.since === null) return { ...row, let: null };
  const { way } = live;
  const held = paused && way.does !== 'done';
  const tells = held ? 'Resume the flow to let this go on' : way.does === 'on' ? `Send it on to ${nameOf(way.to)}` : way.does === 'again' ? `Run it again from ${nameOf(way.from)}` : 'Mark it dealt with: nothing starts';
  return { ...row, let: { does: way.does, tells, paused: held, heldAt: live.since, version: way.version } };
}

/** The items stuck at each step whose destination is gone, by step id. `said` is why, as each step's callout has it. */
export function goneRows(items: readonly IntakeLiveItem[], said: ReadonlyMap<string, string>): Map<string, LiveRow[]> {
  const rows = new Map<string, LiveRow[]>();
  for (const { itemId, title, why, goneAt } of items) {
    if (goneAt === undefined) continue;
    const own = why === null || why === said.get(goneAt) ? null : capital(why);
    rows.set(goneAt, [...(rows.get(goneAt) ?? []), { itemId, title, why: own, let: null }]);
  }
  return rows;
}

/**
 * Which way the + of the free answer `answer` moves to clear the count on the line beside it, as the answers' rows are
 * closer together than the two are tall. Null when neither neighbour has a count, or both do.
 */
export function plusClears(answers: readonly (string | null)[], answer: string | null, countOf: (answer: string | null) => number): 'up' | 'down' | null {
  const at = answers.indexOf(answer);
  const counted = (index: number) => index >= 0 && index < answers.length && countOf(answers[index]!) > 0;
  if (counted(at - 1) === counted(at + 1)) return null;
  return counted(at - 1) ? 'down' : 'up';
}

// As flowboard.css draws the rows: a title on one line, why on two at most, and the space round them.
const ROW_LINE = 17;
const ROW_EDGES = 17;
const WHY_WIDTH = 200;
const ROWS_EDGES = 8;
const MORE_LINE = 25;

/** How tall a step's held rows are. */
export function heldRowsHeight(items: readonly Pick<LiveRow, 'why'>[]): number {
  if (items.length === 0) return 0;
  const rows = items.slice(0, MOST_ROWS).map((item) => ROW_EDGES + ROW_LINE * (1 + (item.why === null ? 0 : Math.min(2, smallLines(item.why, WHY_WIDTH)))));
  return ROWS_EDGES + rows.reduce((sum, row) => sum + row, 0) + (items.length > MOST_ROWS ? MORE_LINE : 0);
}
