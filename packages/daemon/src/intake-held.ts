// Which way a held item goes on when the user lets it (ADR 0029): again from where its flow held it, on along the way
// the check that sent it to Your OK would have sent it otherwise, or nowhere, when it can only be marked done. Read
// from the item's trail and the flow as it stands now, here alone: the window shows it and the daemon goes by it.
import type { IntakeGraph, IntakeHeldWay, IntakeNode, IntakeTrailStep } from './protocol.ts';

/**
 * What holds a huddle, or an agent started in one, back for the user: the cap on those no limit counts by the hour or
 * day, or the usage hold; or, of a message whose agent was removed, its step asking first (`ifGone: hold`).
 */
export type IntakeHoldBack = 'cap' | 'usage' | 'gone';

/** Whether `step` is a decider's answer: not the user's, who may let an item past one. */
export const isDecision = (step: IntakeTrailStep): boolean =>
  step.kind !== 'source' && step.kind !== 'limit' && step.kind !== 'outcome' && step.kind !== 'user' && step.answer !== null;

/** Where the line to `id` leads past any limits: the first step that isn't one, or undefined when it is gone. */
function pastLimits(nodes: ReadonlyMap<string, IntakeNode>, id: string): IntakeNode | undefined {
  let node = nodes.get(id);
  for (const seen = new Set<string>(); node?.kind === 'limit' && !seen.has(node.id); node = nodes.get(node.next)) seen.add(node.id);
  return node;
}

/** The step a held item with trail `steps` goes on from: the last that answered it or let it through, else its source. */
export const goesOnFrom = (steps: readonly IntakeTrailStep[], sourceId: string): string =>
  steps.findLast((step) => isDecision(step) || (step.kind === 'user' && step.answer !== null))?.nodeId ?? sourceId;

/** Which way an item held with trail `steps` goes when the user lets it, in the flow as `graph` has it at `version`. */
export function heldWay(graph: IntakeGraph, version: number, steps: readonly IntakeTrailStep[], sourceId: string): IntakeHeldWay {
  const done: IntakeHeldWay = { does: 'done', version };
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const last = steps.at(-1);
  if (last?.kind !== 'outcome' || last.nodeId === '' || last.answer !== 'hold') {
    const from = goesOnFrom(steps, sourceId);
    return nodes.has(from) || graph.sources.some((source) => source.id === from) ? { does: 'again', from, version } : done;
  }
  const sent = steps.findLast(isDecision);
  const check = sent === undefined ? undefined : nodes.get(sent.nodeId);
  if (sent === undefined || check === undefined || check.kind === 'outcome' || check.kind === 'limit') return done;
  const holds = (to: string) => {
    const node = pastLimits(nodes, to);
    return node?.kind === 'outcome' && node.outcome === 'hold';
  };
  const ends = (to: string) => {
    const node = pastLimits(nodes, to);
    return node === undefined || (node.kind === 'outcome' && (node.outcome === 'hold' || node.outcome === 'drop'));
  };
  // The check has to send it here still: a flow changed since says nothing of what its other lines meant.
  if (!Object.hasOwn(check.next, sent.answer!) || !holds(check.next[sent.answer!]!)) return done;
  const others = Object.entries(check.next).filter(([answer, to]) => answer !== sent.answer && !ends(to));
  if (others.length !== 1) return done;
  const [answer, to] = others[0]!;
  return { does: 'on', from: check.id, answer, to, version };
}
