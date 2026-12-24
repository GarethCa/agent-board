// One item's way through its flow: the steps and lines it took, to light on the board, and its trail as the sheet lists
// it and as it is copied. Pure, so it is unit-tested; TrailSheet draws it.
import type { IntakeFlow, IntakeTestFire, IntakeTrailStep } from '@agent-board/daemon/protocol';
import type { Viewport } from '@xyflow/react';
import { boundsOf } from '../board/editing/snap';
import type { Sides } from '../crews/prefab-board';
import { stepName, type FlowLane, type Rect } from './flow-board-layout';
import { lineKey, stepKey } from './flow-board-paths';
import { centsWords } from './sheets/sheet-edits';

/** The tokens of the steps and lines an item went by. */
export interface TrailKeys {
  steps: string[];
  lines: string[];
}

/**
 * Every step the item passed, and the line it left each one by: the one with its answer, or for a source or a limit the
 * one line. A hold the flow made at no step is at none, and a line the flow has since lost lights nothing.
 */
export function trailKeys(flowId: string, trail: readonly IntakeTrailStep[], lines: readonly Pick<FlowLane['lines'][number], 'from' | 'answer'>[]): TrailKeys {
  const passed = trail.filter(({ nodeId }) => nodeId !== '');
  const took = passed.flatMap(({ nodeId, answer }) => (lines.some((line) => line.from === nodeId && line.answer === answer) ? [lineKey(flowId, nodeId, answer)] : []));
  return { steps: [...new Set(passed.map(({ nodeId }) => stepKey(flowId, nodeId)))], lines: [...new Set(took)] };
}

/**
 * The rules that light an item's way and dim the rest of its board: only the board holding the trail `scope` names, as
 * other boards may be on the page. Empty for no way, so nothing dims with nothing lit.
 */
export function trailRule({ steps, lines }: TrailKeys, scope: string): string {
  const on = [...steps.map((key) => `[data-path-key="${key}"]`), ...lines.map((key) => `[data-path~="${key}"]`)];
  if (on.length === 0) return '';
  const board = `.flow-board:has(> [data-trail="${scope}"])`;
  const lit = `${board} :is(${on.join(', ')})[data-path]`;
  return `${board} [data-path] { opacity: 0.3; } ${lit} { opacity: 1; } ${lit} .flow-board-line { stroke: var(--lane-color); stroke-width: var(--flow-trail-width); } ${lit} .flow-board-line-arrow { fill: var(--lane-color); }`;
}

/** The ids of the steps on an item's way: those it passed, and where each line it took leads. */
export function trailSteps(trail: readonly IntakeTrailStep[], lines: readonly Pick<FlowLane['lines'][number], 'from' | 'to' | 'answer'>[]): string[] {
  const passed = trail.filter(({ nodeId }) => nodeId !== '');
  const led = passed.flatMap(({ nodeId, answer }) => lines.filter((line) => line.from === nodeId && line.answer === answer).map((line) => line.to));
  return [...new Set([...passed.map(({ nodeId }) => nodeId), ...led])];
}

/**
 * The view that has the steps at `rects` clear of what `room` takes from the pane, or null to stay put: it already is, or there is no
 * room left. It never zooms in past `now`; a way too long even at `minZoom` shows its end, on the right.
 */
export function trailViewport(rects: readonly Rect[], now: Viewport, pane: { width: number; height: number }, room: Sides, minZoom: number): Viewport | null {
  const way = boundsOf(rects);
  if (way === undefined) return null;
  const width = pane.width - room.left - room.right;
  const height = pane.height - room.top - room.bottom;
  if (width <= 0 || height <= 0) return null;
  const zoom = Math.min(now.zoom, Math.max(minZoom, Math.min(width / way.width, height / way.height)));
  const inside = (start: number, size: number, from: number, space: number) => start >= from && start + size <= from + space;
  if (zoom === now.zoom && inside(now.x + way.x * zoom, way.width * zoom, room.left, width) && inside(now.y + way.y * zoom, way.height * zoom, room.top, height)) return null;
  const along = (from: number, space: number, at: number, size: number) => from + (size * zoom <= space ? (space - size * zoom) / 2 : space - size * zoom) - at * zoom;
  return { x: along(room.left, width, way.x, way.width), y: along(room.top, height, way.y, way.height), zoom };
}

/** A step as the sheet and the copied text give it. */
export interface TrailRow {
  seq: number;
  kind: IntakeTrailStep['kind'];
  title: string;
  /** When it was: the clock time for the first, then how long after the step before, with what it cost. */
  time: string;
  /** Its answer and why. */
  line: string;
  /** A step that decides, and could not. */
  failed?: true;
}

const DECIDES: ReadonlySet<IntakeTrailStep['kind']> = new Set(['rule', 'function', 'router', 'quickAgent']);

const clock = (at: string) => new Date(at).toLocaleTimeString('en-GB', { hour12: false });

function after(at: string, before: string): string {
  const ms = Date.parse(at) - Date.parse(before);
  if (ms < 1000) return `+${ms} ms`;
  if (ms < 60_000) return `+${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `+${Math.floor(ms / 60_000)} min`;
  return clock(at);
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

export function trailRows(trail: readonly IntakeTrailStep[]): TrailRow[] {
  return trail.map(({ seq, kind, name, answer, reason, at, cost }, index) => {
    const before = trail[index - 1];
    // An outcome's answer is its kind, which its name and why already say.
    const said = kind !== 'outcome' && answer !== null;
    return {
      seq,
      kind,
      // A step that decides and gave no answer could not.
      ...(answer === null && DECIDES.has(kind) && { failed: true as const }),
      title: stepName(name),
      time: [before === undefined ? clock(at) : after(at, before.at), cost === null ? '' : centsWords(cost)].filter(Boolean).join(' · '),
      line: said ? [answer, reason].filter(Boolean).join(' · ') : capital(reason),
    };
  });
}

export const trailText = (item: { title: string; from: string }, trail: readonly IntakeTrailStep[]): string =>
  [`${item.title} (from ${item.from})`, ...trailRows(trail).map(({ time, title, line }, index) => `${index + 1}. ${time}  ${title}: ${line}`)].join('\n');

/** What a dry run of the item through the draft named `name` found, and what the run cost when it asked a model. */
export function replayLine(name: string, { steps, end }: IntakeTestFire): string {
  const found = end.kind === 'outcome' ? `On ${name} it would end at ${stepName(end.name)}.` : `On ${name} it would wait for your approval: ${end.reason.replace(/\.$/, '')}.`;
  const cost = steps.reduce((sum, step) => sum + (step.cost ?? 0), 0);
  return cost > 0 ? `${found} The replay cost ${centsWords(cost)}.` : found;
}

/** The drafts as the replay menu lists them: one with a quick agent step says before the press that it costs money. */
export const replayChoices = <Draft extends Pick<IntakeFlow, 'id' | 'name' | 'graph'>>(drafts: readonly Draft[], replay: (draft: Draft) => void) =>
  drafts.map((draft) => ({
    id: draft.id,
    label: draft.name,
    hint: draft.graph.nodes.some((node) => node.kind === 'quickAgent') ? 'Asks a quick agent, which costs money' : undefined,
    onSelect: () => replay(draft),
  }));

/** Whether a key closes the trail: an Esc no field, dialog or menu has for itself, while the trail was opened last. */
export const closesTrail = (event: Pick<KeyboardEvent, 'key' | 'defaultPrevented'>, { typing, overlay, onTop }: { typing: boolean; overlay: boolean; onTop: boolean }): boolean =>
  event.key === 'Escape' && !event.defaultPrevented && !typing && !overlay && onTop;

/** Runs the item through the draft with nothing done, and says what it found. */
export const replayOn = async (testFire: (flowId: string, itemId: string) => Promise<IntakeTestFire>, draft: Pick<IntakeFlow, 'id' | 'name'>, itemId: string): Promise<string> =>
  replayLine(draft.name, await testFire(draft.id, itemId));
