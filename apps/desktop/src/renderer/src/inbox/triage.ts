import { useSyncExternalStore } from 'react';
import { accepting, onAcceptChange, onAcceptUndone } from './accept-later';
import { onDismissUndone } from './dismiss-later';
import type { NeedsYouEffort, NeedsYouEffortSection, NeedsYouRow } from '../../../shared/needs-you';

/*
 * Triage: the Needs-you list one card at a time. A run holds only what the list can't tell it: the order its items go
 * in, and which the user skipped, dismissed or accepted. What was answered it reads from the list as it is now: an
 * item no longer listed was answered or cleared, somewhere.
 */

/**
 * What the user did with an item, beyond answering it. A dismissal or an accept stands while its row is still listed
 * (its call waiting, or on its way to the daemon) and is taken back only by its Undo.
 */
export type TriageOutcome = 'skipped' | 'dismissed' | 'accepted';

export interface TriageRun {
  /** Every item's key (`triageKey`), in the order the run takes them within a section: Later sends one to the end. */
  order: readonly string[];
  /** The items the user moved past without an answer. */
  outcomes: ReadonlyMap<string, TriageOutcome>;
  /** The items sent to the end of their section with Later. */
  later: ReadonlySet<string>;
  /** Each item's section when last listed, so one that has gone keeps its place in the progress bar. */
  sections: ReadonlyMap<string, NeedsYouEffort>;
}

/** An item of a run: one request, from the agent asking it, since it began. A new request of the same agent is another. */
export const triageKey = (row: Pick<NeedsYouRow, 'agent' | 'kind' | 'since'>): string => `${row.agent.sessionId}:${row.kind}:${row.since}`;

/** What became of an item, as the progress bar draws it. */
export type TriageStep = 'done' | 'dismissed' | 'skipped' | 'now' | 'later' | 'next';

export interface TriageItem {
  key: string;
  step: TriageStep;
  /** Its row as listed now; none once it has gone. */
  row?: NeedsYouRow;
}

export interface TriageGroup {
  id: NeedsYouEffort;
  title: string;
  items: TriageItem[];
  /** Every item settled, the current one in it, or still to come. */
  state: 'done' | 'now' | 'next';
}

export interface TriageView {
  groups: TriageGroup[];
  /** The card shown; none once every item is settled. */
  current?: TriageItem & { row: NeedsYouRow };
  /** Which card this is, counted from 1, of how many in the run. */
  at: number;
  of: number;
  /** How many are still to answer. */
  left: number;
  /** The section just finished, as the run carries straight on into the next. */
  carry?: { from: string; to: string; answered: number; dismissed: number; skipped: number };
  /** What was answered in each section, for All clear: sections with none left out. */
  answered: { id: NeedsYouEffort; title: string; count: number }[];
  dismissed: number;
  skipped: number;
}

const SECTION_TITLES: Record<NeedsYouEffort, string> = { one: 'One click', read: 'Read, then decide', out: 'Outside the app' };
const SECTION_ORDER: readonly NeedsYouEffort[] = ['one', 'read', 'out'];

const listed = (sections: readonly NeedsYouEffortSection[]) => sections.flatMap((section) => section.rows.map((row) => ({ key: triageKey(row), row, section: section.id })));

/** A run through `sections`, in their order, oldest first within each. */
export function startTriage(sections: readonly NeedsYouEffortSection[]): TriageRun {
  const items = listed(sections);
  return { order: items.map((item) => item.key), outcomes: new Map(), later: new Set(), sections: new Map(items.map((item) => [item.key, item.section])) };
}

/**
 * The run as the list stands now: a request new to it joins the end of its section, and an item that moved section is
 * remembered there. The same run when nothing changed.
 */
export function syncTriage(run: TriageRun, sections: readonly NeedsYouEffortSection[]): TriageRun {
  const items = listed(sections);
  const added = items.filter((item) => !run.sections.has(item.key));
  const moved = items.filter((item) => run.sections.has(item.key) && run.sections.get(item.key) !== item.section);
  if (added.length === 0 && moved.length === 0) return run;
  const known = new Map(run.sections);
  for (const item of [...added, ...moved]) known.set(item.key, item.section);
  return { ...run, order: [...run.order, ...added.map((item) => item.key)], sections: known };
}

/** Sends the item to the end of its section. */
export function laterTriage(run: TriageRun, key: string): TriageRun {
  return { ...run, order: [...run.order.filter((each) => each !== key), key], later: new Set([...run.later, key]) };
}

/** Moves the run past the item, which stays in Needs you. */
export const skipTriage = (run: TriageRun, key: string): TriageRun => settle(run, key, 'skipped');

/** Counts the item dismissed: its row is hidden while its Undo waits, and gone once the dismissal lands. */
export const dismissTriage = (run: TriageRun, key: string): TriageRun => settle(run, key, 'dismissed');

const settle = (run: TriageRun, key: string, outcome: TriageOutcome): TriageRun => ({ ...run, outcomes: new Map([...run.outcomes, [key, outcome]]) });

/** Counts the agent's changes, waiting in the run, accepted: from a card or anywhere else. */
export function acceptTriage(run: TriageRun, sessionId: string): TriageRun {
  const keys = run.order.filter((key) => key.startsWith(`${sessionId}:accept:`) && !run.outcomes.has(key));
  return keys.reduce((each, key) => settle(each, key, 'accepted'), run);
}

/**
 * Takes back the agent's `outcome` (an Undo): its item is to answer again. A question's Dismiss is its Skip, which has
 * no Undo, so it stands.
 */
export function undoTriage(run: TriageRun, sessionId: string, outcome: 'dismissed' | 'accepted'): TriageRun {
  const keys = [...run.outcomes].filter(([key, each]) => each === outcome && key.startsWith(`${sessionId}:`) && !key.startsWith(`${sessionId}:asks:`)).map(([key]) => key);
  if (keys.length === 0) return run;
  const outcomes = new Map(run.outcomes);
  for (const key of keys) outcomes.delete(key);
  return { ...run, outcomes };
}

/**
 * The run drawn against the list as it is now (`sections`, without the rows whose dismissal waits): each section's
 * items with what became of them, the card to show, and the counts. An accepted item counts as answered.
 */
export function triageView(run: TriageRun, sections: readonly NeedsYouEffortSection[]): TriageView {
  const live = new Map(listed(sections).map((item) => [item.key, item]));
  const place = new Map(run.order.map((key, index) => [key, index]));
  const stepOf = (key: string): Exclude<TriageStep, 'now'> => {
    const outcome = run.outcomes.get(key);
    if (outcome === 'accepted') return 'done';
    if (outcome !== undefined) return outcome;
    if (!live.has(key)) return 'done';
    return run.later.has(key) ? 'later' : 'next';
  };
  const groups = SECTION_ORDER.map((id) => {
    const keys = run.order.filter((key) => (live.get(key)?.section ?? run.sections.get(key)) === id).sort((x, y) => place.get(x)! - place.get(y)!);
    const items: TriageItem[] = keys.map((key) => {
      const row = live.get(key)?.row;
      return { key, step: stepOf(key), ...(row === undefined ? {} : { row }) };
    });
    return { id, title: SECTION_TITLES[id], items, state: 'next' as TriageGroup['state'] };
  }).filter((group) => group.items.length > 0);
  const pending = (item: TriageItem) => item.step === 'next' || item.step === 'later';
  const all = groups.flatMap((group) => group.items);
  const current = all.find(pending);
  if (current !== undefined) current.step = 'now';
  for (const group of groups) group.state = group.items.includes(current!) ? 'now' : group.items.some(pending) ? 'next' : 'done';
  const count = (items: readonly TriageItem[], step: TriageStep) => items.filter((item) => item.step === step).length;
  const left = all.filter((item) => item.step === 'now' || pending(item)).length;
  const settled = all.length - left;
  const at = groups.findIndex((group) => group.state === 'now');
  const now = groups[at];
  const before = groups[at - 1];
  const carry =
    now !== undefined && before !== undefined && now.items.every((item) => item.step === 'now' || pending(item))
      ? { from: before.title, to: now.title, answered: count(before.items, 'done'), dismissed: count(before.items, 'dismissed'), skipped: count(before.items, 'skipped') }
      : undefined;
  return {
    groups,
    ...(current === undefined ? {} : { current: current as TriageItem & { row: NeedsYouRow } }),
    at: Math.min(settled + 1, all.length),
    of: all.length,
    left,
    ...(carry === undefined ? {} : { carry }),
    answered: groups.map((group) => ({ id: group.id, title: group.title, count: count(group.items, 'done') })).filter((group) => group.count > 0),
    dismissed: count(all, 'dismissed'),
    skipped: count(all, 'skipped'),
  };
}

/*
 * The window's run, kept outside React until the app restarts: leaving keeps its place, and the list offers Resume
 * while any item from it is left. `active` is whether the panel draws the run, or the list.
 */
export interface TriageState {
  run: TriageRun;
  active: boolean;
}

let state: TriageState | undefined;
const listeners = new Set<() => void>();

function set(next: TriageState | undefined): void {
  if (next === state) return;
  state = next;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The window's run, kept current; none before T, and none once a finished run is left. */
export function useTriage(): TriageState | undefined {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

/** Whether the panel draws a run now, for a popover whose Esc must leave the run before it closes. */
export const triageActive = (): boolean => state?.active === true;

/** Starts a run through `sections`, or resumes the one left while any item of it is still to answer. */
export function startOrResumeTriage(sections: readonly NeedsYouEffortSection[]): void {
  const resumes = state !== undefined && triageView(state.run, sections).left > 0;
  // An accept already waiting on its Undo is answered: its card isn't drawn.
  const run = [...accepting()].reduce(acceptTriage, resumes ? syncTriage(state!.run, sections) : startTriage(sections));
  set({ run, active: true });
}

/** Leaves the run: its place is kept for Resume, unless nothing of it is left. */
export function leaveTriage(sections: readonly NeedsYouEffortSection[]): void {
  if (state === undefined) return;
  set(triageView(state.run, sections).left > 0 ? { ...state, active: false } : undefined);
}

/** Changes the run (Later, Skip, Dismiss, or a request arriving). */
export function updateTriage(change: (run: TriageRun) => TriageRun): void {
  if (state === undefined) return;
  const run = change(state.run);
  if (run !== state.run) set({ ...state, run });
}

/** Forgets the run: for a test or the gallery, which start with none. */
export const resetTriage = (): void => set(undefined);

// An accept started anywhere counts its item answered, and an Undo, from wherever it is pressed, takes its outcome back.
// Subscribed for the app's life when this module loads; tests share these, each case starting with `resetTriage`.
let wasAccepting = accepting();
onAcceptChange(() => {
  const now = accepting();
  for (const sessionId of now) if (!wasAccepting.has(sessionId)) updateTriage((run) => acceptTriage(run, sessionId));
  wasAccepting = now;
});
onAcceptUndone((sessionId) => updateTriage((run) => undoTriage(run, sessionId, 'accepted')));
onDismissUndone((sessionId) => updateTriage((run) => undoTriage(run, sessionId, 'dismissed')));
