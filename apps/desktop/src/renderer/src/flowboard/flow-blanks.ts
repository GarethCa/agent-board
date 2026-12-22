// The blanks in a flow: settings a step needs before items get through it, such as a source's repo or a huddle's zone.
// The guide on a new flow asks for them one at a time. Pure, so the rules are unit-tested.
import type { IntakeGraph } from '@agent-board/daemon/protocol';

/** The setting a blank asks for. A queue is picked whole: its zone comes with it. */
export type BlankField = 'repos' | 'teams' | 'question' | 'zoneId' | 'queue' | 'agentId';

export interface Blank {
  stepId: string;
  /** The step's name, as its card has it. */
  stepName: string;
  field: BlankField;
}

const said = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const listed = (value: unknown) => (Array.isArray(value) ? value : [value]).map(said).filter((each) => each !== '').join(', ');

/** The setting the guide asks `step` for, and what it is now: empty while blank. A pull request source with no repos watches them all, so it isn't asked. */
function settingOf(step: IntakeGraph['sources'][number] | IntakeGraph['nodes'][number]): { field: BlankField; value: string } | null {
  const { config } = step as { config: Record<string, unknown> };
  if (step.kind === 'github') return { field: 'repos', value: listed(config.repos) };
  if (step.kind === 'linear') return { field: 'teams', value: listed(config.teams) };
  if (step.kind === 'quickAgent') return { field: 'question', value: said(config.question) };
  if (step.kind !== 'outcome') return null;
  if (step.outcome === 'huddle') return { field: 'zoneId', value: said(config.zoneId) };
  if (step.outcome === 'queue') return { field: 'queue', value: said(config.zoneId) === '' ? '' : said(config.queue) };
  if (step.outcome === 'agent' && config.itemAgent !== true) return { field: 'agentId', value: said(config.agentId) };
  return null;
}

/** `graph`'s blanks, its sources' first, then its steps' in their order. */
export function blanksOf(graph: IntakeGraph): Blank[] {
  return [...graph.sources, ...graph.nodes].flatMap((step) => {
    const setting = settingOf(step);
    return setting?.value === '' ? [{ stepId: step.id, stepName: step.name, field: setting.field }] : [];
  });
}

/** `graph` with `settings` in step or source `id`'s config; null when it has no such step. */
export function fillBlank(graph: IntakeGraph, id: string, settings: Record<string, unknown>): IntakeGraph | null {
  if (![...graph.sources, ...graph.nodes].some((step) => step.id === id)) return null;
  const filled = <Step extends { id: string; config: object }>(step: Step): Step => (step.id === id ? { ...step, config: { ...step.config, ...settings } } : step);
  return { sources: graph.sources.map(filled), nodes: graph.nodes.map(filled) };
}

/**
 * Where the guide is: the blank it asks for, the `n`th of the `of` the flow was made with; a webhook source, whose
 * address the user's service must be given; or done, with nothing left.
 */
export type GuideAt = { blank: Blank; n: number; of: number } | { webhook: { id: string; name: string } } | 'done';

/** The guide on one step the user clicked: its setting as it is now, to change; or a webhook source's address. */
export type GuideOn = { blank: Blank; value: string } | { webhook: { id: string; name: string } };

const webhookIn = (sources: IntakeGraph['sources']) => {
  const source = sources.find(({ kind }) => kind === 'webhook');
  return source === undefined ? undefined : { webhook: { id: source.id, name: source.name } };
};

/**
 * Where a guide that began with blanks `asked` is, with the flow now `graph`: the first still blank, so one filled on
 * its step is passed over and one undone is asked again, then a webhook's address. Null when there is nothing to
 * guide: it asked about nothing, or every step it asked about is gone.
 */
export function guideAt(asked: readonly Blank[], graph: IntakeGraph): GuideAt | null {
  const webhook = webhookIn(graph.sources);
  const steps = new Set([...graph.sources, ...graph.nodes].map((step) => step.id));
  if (!asked.some((blank) => steps.has(blank.stepId))) return asked.length === 0 ? (webhook ?? null) : null;
  const now = blanksOf(graph);
  for (const [index, was] of asked.entries()) {
    const blank = now.find((each) => each.stepId === was.stepId);
    if (blank !== undefined) return { blank, n: index + 1, of: asked.length };
  }
  return webhook ?? 'done';
}

/** The guide on step or source `id` of `graph`; null when it has nothing to ask there. */
export function guideOn(graph: IntakeGraph, id: string): GuideOn | null {
  const step = [...graph.sources, ...graph.nodes].find((each) => each.id === id);
  if (step === undefined) return null;
  const setting = settingOf(step);
  if (setting !== null) return { blank: { stepId: step.id, stepName: step.name, field: setting.field }, value: setting.value };
  return webhookIn(graph.sources.filter((source) => source.id === id)) ?? null;
}

/** What a list typed with commas or spaces names. */
export const namesIn = (text: string): string[] => text.split(/[\s,]+/).filter((name) => name !== '');

/** `text` as a GitHub repo, `owner/name`, from that or its address; null when it is neither. */
export function repoFrom(text: string): string | null {
  const repo = text.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/(\.git)?\/?$/, '');
  return /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.split('/').some((part) => /^\.+$/.test(part)) ? repo : null;
}
