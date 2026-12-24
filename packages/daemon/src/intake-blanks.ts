// The blanks in a flow: settings a step needs before items get through it, such as a source's repo or a huddle's zone.
// A flow with any is not set up yet. Pure, and shared with the app, whose guide asks for them.
import type { IntakeGraph } from './protocol.ts';

/** The setting a blank asks for. A queue is picked whole: its zone comes with it. */
type BlankField = 'repos' | 'teams' | 'question' | 'zoneId' | 'queue' | 'agentId';

export interface Blank {
  stepId: string;
  /** The step's name, as its card has it. */
  stepName: string;
  field: BlankField;
}

const said = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const listed = (value: unknown) => (Array.isArray(value) ? value : [value]).map(said).filter((each) => each !== '').join(', ');

/** The setting the guide asks `step` for, and what it is now: empty while blank. A pull request source with no repos watches them all, so it isn't asked. */
export function settingOf(step: IntakeGraph['sources'][number] | IntakeGraph['nodes'][number]): { field: BlankField; value: string } | null {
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
