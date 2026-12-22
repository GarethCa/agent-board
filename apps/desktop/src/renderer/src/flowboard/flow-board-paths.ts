// Which steps and lines light up together when the user points at, or tabs to, one of them on a flow board. Each
// drawn step and line carries its path as tokens in `data-path`; whatever is pointed at names one token in
// `data-path-key`. A CSS rule or two then lights every element carrying that token and the rest dim, with no step or line
// drawn again. Pure, so the rules are unit-tested; FlowBoard draws them.
import type { FlowLane } from './flow-board-layout';

/** The token a step goes by. Encoded, so a token never holds a space, a quote or a colon of its own. */
export const stepKey = (flowId: string, id: string) => `s:${encodeURIComponent(flowId)}:${encodeURIComponent(id)}`;

/** The token a line goes by: the step it leaves and the answer it carries, as only one line leaves with each answer. */
export const lineKey = (flowId: string, from: string, answer: string | null) => `l:${encodeURIComponent(flowId)}:${encodeURIComponent(from)}:${encodeURIComponent(answer ?? '')}`;

/** Each step's and each line's path in `lane`, by the step's id and the line's: the tokens that light it. */
export interface LanePaths {
  steps: ReadonlyMap<string, string>;
  lines: ReadonlyMap<string, string>;
}

/**
 * A line lights with the steps at its ends, so pointing at it, or at its answer, lights its way from one step to the
 * next. A step lights with its lines in and out and the steps they join, so pointing at it lights everything one line
 * away.
 */
export function lanePaths({ flowId, nodes, lines }: Pick<FlowLane, 'flowId' | 'nodes' | 'lines'>): LanePaths {
  const steps = new Map<string, Set<string>>(nodes.map((node) => [node.id, new Set([stepKey(flowId, node.id)])]));
  const paths = new Map<string, string>();
  for (const line of lines) {
    const key = lineKey(flowId, line.from, line.answer);
    const from = stepKey(flowId, line.from);
    const to = stepKey(flowId, line.to);
    paths.set(line.id, [key, from, to].join(' '));
    for (const [at, other] of [[line.from, to], [line.to, from]] as const) {
      steps.get(at)?.add(key);
      steps.get(at)?.add(other);
    }
  }
  return { steps: new Map([...steps].map(([id, keys]) => [id, [...keys].join(' ')])), lines: paths };
}

/**
 * The rules that light everything on `key`'s path, inside a board that has something lit: at full strength, where the
 * rest dims, and its lines in their lane's own colour. Each is a step more particular than the rule that dims.
 */
export const litRule = (key: string) => {
  const lit = `.flow-board[data-lit] [data-path][data-path~="${key}"]`;
  return `${lit} { opacity: 1; } ${lit} .flow-board-line { stroke: var(--lane-color); } ${lit} .flow-board-line-arrow { fill: var(--lane-color); }`;
};

/** The token under `target`: on it or round it. Never one inside it, as the board round every step and line is. */
export function keyAt(target: EventTarget | Pick<Element, 'closest'> | null): string | null {
  if (target === null || !('closest' in target)) return null;
  const at = target.closest('[data-path-key]');
  return at?.getAttribute('data-path-key') ?? null;
}
