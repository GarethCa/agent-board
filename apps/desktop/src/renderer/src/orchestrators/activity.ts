// The Activity tab's lines: what an orchestrator did and tried, and the hand-offs of any agent, from the daemon's activity log. Pure, so
// the wording is unit-tested.
import { DEFAULT_ACTIVITY_LIMIT, type OrchestratorAction, type OrchestratorActivity } from '@agent-board/daemon/protocol';

/**
 * Each action's verb, as done and as tried; what goes before the name of what it acted on (`of`) and after it (`after`),
 * and what it acted on when the line names nothing (an agent, without).
 */
const VERBS: Record<OrchestratorAction, { done: string; tried: string; of?: string; after?: string; nothing?: string }> = {
  spawn: { done: 'started', tried: 'start' },
  send: { done: 'sent', tried: 'send' },
  interrupt: { done: 'stopped the turn of', tried: 'stop the turn of' },
  effort: { done: 'changed the reasoning effort of', tried: 'change the reasoning effort of' },
  'pin-expanded': { done: 'kept open', tried: 'keep open' },
  'unpin-expanded': { done: 'unpinned', tried: 'unpin' },
  role: { done: 'changed the role of', tried: 'change the role of' },
  continue: { done: 'continued', tried: 'continue', after: ' on credits' },
  restart: { done: 'restarted', tried: 'restart' },
  pause: { done: 'paused', tried: 'pause' },
  wake: { done: 'woke', tried: 'wake' },
  close: { done: 'closed', tried: 'close' },
  remove: { done: 'removed', tried: 'remove' },
  'ask-remove': { done: 'asked the user to remove', tried: 'ask the user to remove', nothing: 'tiles' },
  handover: { done: 'handed over the crew of', tried: 'hand over the crew of' },
  'add-edge': { done: 'added an edge into', tried: 'add an edge into' },
  'remove-edge': { done: 'removed an edge into', tried: 'remove an edge into' },
  handoff: { done: 'handed off to', tried: 'hand off to' },
  move: { done: 'moved', tried: 'move', nothing: 'a tile' },
  arrange: { done: 'arranged', tried: 'arrange', nothing: 'a zone' },
  'arrange-board': { done: 'arranged', tried: 'arrange', nothing: 'the board' },
  'arrange-huddle': { done: 'arranged', tried: 'arrange', nothing: "a huddle's board" },
  'add-zone': { done: 'made', tried: 'make', of: 'the zone ', nothing: 'a zone' },
  'change-zone': { done: 'changed', tried: 'change', of: 'the zone ', nothing: 'a zone' },
  'remove-zone': { done: 'removed', tried: 'remove', of: 'the zone ', nothing: 'a zone' },
  'zone-layout': { done: 'set the layout of', tried: 'set the layout of', of: 'the zone ', nothing: 'a zone' },
  'add-note': { done: 'added', tried: 'add', nothing: 'a note' },
  'edit-note': { done: 'edited', tried: 'edit', nothing: 'a note' },
  'remove-note': { done: 'removed', tried: 'remove', nothing: 'a note' },
  'export-whiteboard': { done: 'exported', tried: 'export', of: 'the whiteboard ', nothing: 'a whiteboard' },
  'delete-item': { done: 'deleted', tried: 'delete', nothing: 'a board item' },
  pass: { done: 'passed', tried: 'pass', nothing: 'a note' },
  'add-shape': { done: 'drew', tried: 'draw', nothing: 'a shape' },
  'add-diagram': { done: 'drew', tried: 'draw', nothing: 'a diagram' },
  'edit-shape': { done: 'edited', tried: 'edit', nothing: 'a shape' },
  'remove-shape': { done: 'removed', tried: 'remove', nothing: 'a shape' },
  connect: { done: 'connected', tried: 'connect', nothing: 'two items' },
  'edit-connector': { done: 'edited', tried: 'edit', nothing: 'a connector' },
  'remove-connector': { done: 'removed', tried: 'remove', nothing: 'a connector' },
  'add-clock': { done: 'added', tried: 'add', nothing: 'a clock' },
  'remove-clock': { done: 'removed', tried: 'remove', nothing: 'a clock' },
  hold: { done: 'held', tried: 'hold', of: 'the zone ', after: ' for usage', nothing: 'a zone' },
  release: { done: 'released', tried: 'release', of: 'the zone ', nothing: 'a zone' },
  'set-role': { done: 'set', tried: 'set', of: 'the default role ', nothing: 'a default role' },
  'remove-role': { done: 'removed', tried: 'remove', of: 'the default role ', nothing: 'a default role' },
  'save-prefab': { done: 'saved', tried: 'save', of: 'the crew prefab ', nothing: 'a crew prefab' },
  'remove-prefab': { done: 'removed', tried: 'remove', of: 'the crew prefab ', nothing: 'a crew prefab' },
  'save-clock-template': { done: 'saved', tried: 'save', of: 'the clock template ', nothing: 'a clock template' },
  'remove-clock-template': { done: 'removed', tried: 'remove', of: 'the clock template ', nothing: 'a clock template' },
  'stop-crew': { done: 'stopped', tried: 'stop', of: 'the crew ', nothing: 'a crew' },
  'crew-round': { done: 'gave another round to', tried: 'give another round to', of: 'the crew ', nothing: 'a crew' },
  'crew-go-on': { done: 'let', tried: 'let', of: 'the crew ', after: ' go on', nothing: 'a crew' },
  'crew-send-back': { done: 'sent back', tried: 'send back', of: 'the work of the crew ', nothing: 'the work of a crew' },
  'crew-go-on-without': { done: 'let', tried: 'let', of: 'the crew ', after: ' go on without what was missing', nothing: 'a crew' },
  'crew-restore': { done: 'restored', tried: 'restore', of: 'the work of the crew ', nothing: 'the work of a crew' },
  'set-status': { done: 'set the status of', tried: 'set the status of' },
  rename: { done: 'renamed', tried: 'rename' },
  watches: { done: 'changed the huddle watches of', tried: 'change the huddle watches of' },
  'new-agents-on': { done: 'changed where new agents go for', tried: 'change where new agents go for' },
};

/** What the line says it did to whom ("started web impl"), or tried to ("tried to close …"). */
export function activityText(entry: OrchestratorActivity): string {
  const verb = VERBS[entry.action];
  const target = `${entry.targetName === null ? (verb.nothing ?? 'an agent') : `${verb.of ?? ''}${entry.targetName}`}${verb.after ?? ''}`;
  return entry.outcome === 'done' ? `${verb.done} ${target}` : `tried to ${verb.tried} ${target}`;
}

/** `lines` (newest first) with `logged` first if it is a new line of `orchestratorId`'s; else `lines` itself. */
export function withLogged(
  lines: readonly OrchestratorActivity[],
  orchestratorId: string,
  logged: OrchestratorActivity,
): readonly OrchestratorActivity[] {
  if (logged.orchestratorId !== orchestratorId || lines.some((line) => line.id === logged.id)) return lines;
  return [logged, ...lines];
}

/** `lines` (newest first) with `page`, a page of older lines, after them: each once. */
export function withOlder(lines: readonly OrchestratorActivity[], page: readonly OrchestratorActivity[]): readonly OrchestratorActivity[] {
  const known = new Set(lines.map((line) => line.id));
  return [...lines, ...page.filter((line) => !known.has(line.id))];
}

/** Whether a page that came back with `count` lines may have more after it: it was full. */
export const mayHaveOlder = (count: number): boolean => count >= DEFAULT_ACTIVITY_LIMIT;
