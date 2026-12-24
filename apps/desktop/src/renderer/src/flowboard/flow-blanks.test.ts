import { describe, expect, it } from 'vitest';
import type { IntakeGraph, IntakeOutcomeKind } from '@agent-board/daemon/protocol';
import { blanksOf, fillBlank, guideAt, guideOn, namesIn, repoFrom } from './flow-blanks';
import { FLOW_STARTERS, SOURCE_STARTS } from './flow-starters';

const ISSUES = FLOW_STARTERS.find((start) => start.id === 'issues-to-agents')!.graph;
const outcome = (kind: IntakeOutcomeKind, config: Record<string, unknown>): IntakeGraph => ({ sources: [], nodes: [{ id: 'end', kind: 'outcome', name: 'End', outcome: kind, config }] });
const fields = (graph: IntakeGraph) => blanksOf(graph).map((blank) => blank.field);

describe('blanksOf', () => {
  it('lists each step missing a setting it needs, sources first', () => {
    expect(blanksOf(ISSUES)).toEqual([
      { stepId: 'issues', stepName: 'GitHub issues', field: 'repos' },
      { stepId: 'sort', stepName: 'Worth building?', field: 'question' },
      { stepId: 'build', stepName: 'An agent builds it', field: 'zoneId' },
    ]);
  });

  it('counts an empty list or only spaces as blank', () => {
    expect(fields(fillBlank(ISSUES, 'issues', { repos: [] })!)).toContain('repos');
    expect(fields(fillBlank(ISSUES, 'sort', { question: '  ' })!)).toContain('question');
    expect(fields(fillBlank(ISSUES, 'issues', { repos: ['acme/app'] })!)).not.toContain('repos');
  });

  it('asks for a queue until it has both its zone and its queue, and for no agent where the item names it', () => {
    expect(fields(outcome('queue', {}))).toEqual(['queue']);
    expect(fields(outcome('queue', { zoneId: 'z' }))).toEqual(['queue']);
    expect(fields(outcome('queue', { zoneId: 'z', queue: 'q' }))).toEqual([]);
    expect(fields(outcome('agent', {}))).toEqual(['agentId']);
    expect(fields(outcome('agent', { itemAgent: true }))).toEqual([]);
    expect(fields(outcome('message', { to: 'prAuthorAgent' }))).toEqual([]);
    expect(fields(outcome('hold', {}))).toEqual([]);
  });
});

describe('fillBlank', () => {
  it('sets a source’s or a step’s settings and keeps its others', () => {
    const graph = fillBlank(fillBlank(ISSUES, 'issues', { labels: ['bug'] })!, 'issues', { repos: ['acme/app'] })!;
    expect(graph.sources[0]!.config).toEqual({ labels: ['bug'], repos: ['acme/app'] });
    expect(graph.nodes).toEqual(ISSUES.nodes);
  });

  it('is null for a step the flow no longer has', () => expect(fillBlank(ISSUES, 'gone', {})).toBeNull());
});

describe('guideAt', () => {
  const asked = blanksOf(ISSUES);
  const repo = fillBlank(ISSUES, 'issues', { repos: ['acme/app'] })!;

  it('goes to the next blank as each is filled, counted out of those it began with, then is done', () => {
    expect(guideAt(asked, ISSUES)).toMatchObject({ blank: { field: 'repos' }, n: 1, of: 3 });
    expect(guideAt(asked, repo)).toMatchObject({ blank: { field: 'question' }, n: 2, of: 3 });
    const asks = fillBlank(repo, 'sort', { question: 'Is it worth building?' })!;
    expect(guideAt(asked, asks)).toMatchObject({ blank: { field: 'zoneId' }, n: 3, of: 3 });
    expect(guideAt(asked, fillBlank(asks, 'build', { zoneId: 'z' })!)).toBe('done');
  });

  it('is gone with the flow’s steps, as after an undo', () => expect(guideAt(asked, { sources: [], nodes: [] })).toBeNull());
});

describe('a webhook’s address', () => {
  const webhook = SOURCE_STARTS.find((start) => start.id === 'webhook')!.graph;
  const incidents = FLOW_STARTERS.find((start) => start.id === 'incidents')!.graph;

  it('is the guide’s only step with no blanks, and its last after them', () => {
    expect(guideAt([], webhook)).toEqual({ webhook: { id: 'webhook', name: 'Webhook' } });
    const asked = blanksOf(incidents);
    expect(guideAt(asked, incidents)).toMatchObject({ n: 1, of: 2 });
    const filled = fillBlank(fillBlank(incidents, 'respond', { zoneId: 'z' })!, 'later', { zoneId: 'z', queue: 'q' })!;
    expect(guideAt(asked, filled)).toEqual({ webhook: { id: 'incidents', name: 'Incidents' } });
  });

  it('is not given for a flow with no webhook and nothing to ask', () => expect(guideAt([], SOURCE_STARTS.find((start) => start.id === 'changes')!.graph)).toBeNull());
});

describe('guideOn', () => {
  it('asks for a source’s or an end’s setting, with what it is now', () => {
    const graph = fillBlank(ISSUES, 'issues', { repos: ['acme/app', 'acme/web'] })!;
    expect(guideOn(graph, 'issues')).toEqual({ blank: { stepId: 'issues', stepName: 'GitHub issues', field: 'repos' }, value: 'acme/app, acme/web' });
    expect(guideOn(graph, 'build')).toMatchObject({ blank: { field: 'zoneId' }, value: '' });
  });

  it('gives a webhook’s address, and nothing for a step with no setting or one that is gone', () => {
    expect(guideOn(SOURCE_STARTS.find((start) => start.id === 'webhook')!.graph, 'webhook')).toEqual({ webhook: { id: 'webhook', name: 'Webhook' } });
    expect(guideOn(ISSUES, 'drop')).toBeNull();
    expect(guideOn(ISSUES, 'gone')).toBeNull();
  });
});

describe('namesIn', () => {
  it('reads names apart by commas or spaces', () => expect(namesIn(' acme/app, acme/web  acme/api,')).toEqual(['acme/app', 'acme/web', 'acme/api']));
});

describe('repoFrom', () => {
  it('reads owner/name or the repo’s address, and nothing else', () => {
    expect(repoFrom(' acme/app ')).toBe('acme/app');
    expect(repoFrom('https://github.com/acme/app.git')).toBe('acme/app');
    expect(repoFrom('https://github.com/acme/app/')).toBe('acme/app');
    expect(repoFrom('acme')).toBeNull();
    expect(repoFrom('acme/app/issues')).toBeNull();
    expect(repoFrom('../app')).toBeNull();
  });
});
