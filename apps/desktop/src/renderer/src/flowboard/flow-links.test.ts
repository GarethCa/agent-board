import { describe, expect, it } from 'vitest';
import type { Agent, IntakeFlow, IntakeOrigin, IntakeOutcomeNode, TakenJob } from '@agent-board/daemon/protocol';
import { flowsListed, flowWords, landingsByZone, landingsLine, originsByRef } from './flow-links';

const end = (id: string, outcome: IntakeOutcomeNode['outcome'], zoneId?: string) => ({ id, kind: 'outcome', name: id, outcome, config: zoneId === undefined ? {} : { zoneId } }) as IntakeOutcomeNode;
const flow = (id: string, name: string, nodes: IntakeOutcomeNode[] = [], more: Partial<IntakeFlow> = {}) =>
  ({ id, name, boardId: 'brd_flows', version: 12, draft: null, graph: { sources: [], nodes }, ...more }) as IntakeFlow;
const origin = (ref: string, flowId: string, more: Partial<IntakeOrigin> = {}): IntakeOrigin => ({ kind: 'huddle', ref, flowId, itemId: `itm_${ref}`, at: '2026-12-01T09:00:00.000Z', version: 11, ...more });
const agent = (sessionId: string, zoneId: string, endedAt: string | null = null) => ({ sessionId, zoneId, endedAt }) as Agent;

describe('originsByRef', () => {
  it('says which flow started an agent or a job, on the version its item ran on', () => {
    const origins = originsByRef([flow('f1', 'Implementers')], [origin('a1', 'f1'), origin('j1', 'f1', { kind: 'job', version: null })]);
    expect(origins.get('a1')).toEqual({ flowId: 'f1', name: 'Implementers', boardId: 'brd_flows', itemId: 'itm_a1', version: 11 });
    expect(origins.get('j1')?.version).toBeNull();
    expect(origins.get('by-hand')).toBeUndefined();
  });

  it('leaves out what a flow no longer there started', () => {
    expect(originsByRef([], [origin('a1', 'f1')]).size).toBe(0);
  });
});

describe('flowsListed', () => {
  it('leaves out the flows of a board that is not listed, and what they started, until it is listed again', () => {
    const flows = [flow('f1', 'Implementers'), flow('f2', 'Triage', [], { boardId: 'brd_ops' })];
    const made = [origin('a1', 'f1'), origin('a2', 'f2')];
    const refs = (...boards: string[]) => [...originsByRef(flowsListed(flows, boards.map((id) => ({ id }))), made).keys()];
    expect(refs('brd_flows', 'brd_ops')).toEqual(['a1', 'a2']);
    expect(refs('brd_ops')).toEqual(['a2']);
    expect(refs('brd_flows', 'brd_ops')).toEqual(['a1', 'a2']);
    expect(refs()).toEqual([]);
  });
});

describe('landingsByZone', () => {
  const landings = (flows: IntakeFlow[], made: IntakeOrigin[] = [], agents: Agent[] = [], taken: [string, string][] = []) =>
    landingsByZone(flows, originsByRef(flows, made), agents, new Map(taken.map(([sessionId, jobId]) => [sessionId, [{ sessionId, queueId: 'q', job: { id: jobId } } as unknown as TakenJob]])));

  it('names each flow whose huddles or jobs land in a zone once, by the first step that lands there', () => {
    const flows = [flow('f1', 'Implementers', [end('hold', 'hold'), end('start', 'huddle', 'z1'), end('queue', 'queue', 'z1'), end('other', 'queue', 'z2')])];
    const found = landings(flows);
    expect(found.get('z1')).toEqual([{ flowId: 'f1', name: 'Implementers', boardId: 'brd_flows', stepId: 'start', running: 0 }]);
    expect(found.get('z2')?.map((each) => each.stepId)).toEqual(['other']);
    expect(found.has('')).toBe(false);
  });

  it('leaves out a draft, which sends nothing yet', () => {
    expect(landings([flow('f1', 'Implementers', [end('start', 'huddle', 'z1')], { draft: {} as IntakeFlow['draft'] })]).size).toBe(0);
  });

  it('counts the live agents there the flow started, and those on a job it added, each once', () => {
    const flows = [flow('f1', 'Implementers', [end('start', 'huddle', 'z1')]), flow('f2', 'Reviews', [end('q', 'queue', 'z1')])];
    const made = [origin('a1', 'f1'), origin('ended', 'f1'), origin('moved', 'f1'), origin('j1', 'f1', { kind: 'job' }), origin('j2', 'f2', { kind: 'job' })];
    const agents = [agent('a1', 'z1'), agent('ended', 'z1', '2026-12-01T10:00:00.000Z'), agent('moved', 'z2'), agent('taker', 'z1'), agent('by-hand', 'z1')];
    const found = landings(flows, made, agents, [['a1', 'j1'], ['taker', 'j2']]);
    expect(found.get('z1')?.map(({ name, running }) => [name, running])).toEqual([['Implementers', 1], ['Reviews', 1]]);
  });
});

describe('landingsLine', () => {
  const landing = (name: string, running: number) => ({ flowId: name, name, boardId: 'b', stepId: 's', running });

  it('says which flow lands in the zone and how many of its agents run there', () => {
    expect(landingsLine([landing('Implementers', 2)])).toBe('Implementers flow lands here · 2 running');
    expect(landingsLine([landing('Implementers', 0)])).toBe('Implementers flow lands here');
  });

  it('counts several flows as one', () => {
    expect(landingsLine([landing('Implementers', 2), landing('Reviews', 1)])).toBe('2 flows land here · 3 running');
  });

  it('says flow once for one already named so', () => {
    expect(flowWords('Release Flow')).toBe('Release Flow');
    expect(flowWords('Overflow')).toBe('Overflow flow');
  });
});
