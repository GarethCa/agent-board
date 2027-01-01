import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent, ClockStatus, Zone } from '@agent-board/daemon/protocol';
import { agentFixture } from '../../../../../../packages/daemon/test/agent-fixture';
import { useCardReads, type CardActions, type CardReads } from './card-reads';
import { withTiles } from './tiles';
import { zoneFixture } from './zone-fixture';
import { withZone } from './zone-nodes';

const agent = (id: string, fields: Partial<Agent> = {}): Agent => ({ ...agentFixture({}), sessionId: id, name: `Agent ${id}`, zoneId: 'shop', ...fields });

/** What the cards of a board with these agents read. */
function reads(agents: Agent[], { zone = {}, clocks = new Map<string, ClockStatus>(), actions, framed = [] as string[] }: { zone?: Partial<Zone>; clocks?: ReadonlyMap<string, ClockStatus>; actions?: CardActions; framed?: string[] } = {}): CardReads {
  let made: CardReads | undefined;
  const nodes = withTiles(withZone([], zoneFixture('shop', zone)), agents, [], []);
  const Card = () => {
    made = useCardReads({ agents, externals: [], nodes, frames: framed.length === 0 ? [] : [{ members: framed } as never], clocks, shows: 'explicit' }, actions);
    return null;
  };
  renderToStaticMarkup(createElement(Card));
  return made!;
}

describe('what a board’s cards read', () => {
  it('is an agent as it is now, and nothing for one that is gone', () => {
    const doc = { id: 'd1', title: 'Notes' } as Agent['docs'][number];
    const { plans, documents, steps, todos, clocks } = reads([agent('1', { name: 'Rosa', docs: [doc] }), agent('2', { endedAt: '2026-01-05T09:00:00.000Z', position: { x: 20, y: 44, z: 0 } })]);
    expect([plans.find('1')?.name, steps.name('1'), todos.name('1'), clocks.agentName('1')]).toEqual(['Rosa', 'Rosa', 'Rosa', 'Rosa']);
    expect([plans.find('x'), steps.name('x'), todos.harness('x'), clocks.agentName('x')]).toEqual([undefined, undefined, undefined, undefined]);
    expect(documents.find('1', 'd1')?.document).toBe(doc);
    expect([documents.find('1', 'd2'), documents.find('x', 'd1')]).toEqual([undefined, undefined]);
    expect([steps.live('1'), steps.live('2'), steps.live('x')]).toEqual([true, false, false]);
  });

  it('is who is in a zone, and who needs you', () => {
    const summary = reads([agent('1', { state: 'running' }), agent('2', { state: 'needs-permission' })], { zone: { folded: true } }).summaries.get('shop')!;
    expect(summary.needsYou).toBe(1);
    expect(summary.line).toMatch(/1 working/i);
  });

  it('is the tiles placed by hand, and who is in a crew’s frame', () => {
    const { handPlaced, crewView } = reads([agent('1')], { zone: { handPlaced: ['agent:1'] }, framed: ['1', '2'] });
    expect([...handPlaced]).toEqual(['agent:1']);
    expect([...crewView.framed]).toEqual(['1', '2']);
  });

  it('opens an agent for a crew’s card only while it is there', () => {
    const opened: string[] = [];
    const nothing = () => {};
    const actions: CardActions = { openDocument: nothing, openPlan: nothing, openAgent: ({ name }) => opened.push(name), openPullRequest: nothing, editClock: nothing, stopCrew: nothing, whyNoStart: () => undefined, startFromIssue: nothing };
    const { crews } = reads([agent('1')], { actions });
    crews.openAgent('1');
    crews.openAgent('x');
    expect(opened).toEqual(['Agent 1']);
  });
});
