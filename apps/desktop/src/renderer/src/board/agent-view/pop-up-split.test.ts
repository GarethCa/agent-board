import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import type { PaneRow } from '../../session/SessionBody';
import { rowAgentDrag } from '../../session/window-drags';
import { usePopUpSplit } from './use-agent-view-row';

type Args = Parameters<typeof usePopUpSplit>;

const agent = (sessionId: string) => ({ sessionId, name: sessionId, zoneId: 'z1', endedAt: null }) as Agent;
const [chat, builder, reviewer, other] = ['chat', 'builder', 'reviewer', 'other'].map(agent) as [Agent, Agent, Agent, Agent];
const does = { openBeside: vi.fn(), openHere: vi.fn(), select: vi.fn(), close: vi.fn(), dragOf: (key: string) => `drag of ${key}` };
const pick = vi.fn();
const tabSelect = vi.fn();
const NO_HOOKS = {} as Parameters<ReturnType<typeof usePopUpSplit>['menuOf']>[1];

beforeEach(() => vi.clearAllMocks());

/** The row of a huddle's chat and two helpers, the chat shown, over a body of these panes. */
function splitOf({ panes, view, popped = [], from, none }: { panes?: Partial<PaneRow>; view?: string; popped?: string[]; from?: string; none?: boolean } = {}) {
  const row = { row: [chat, builder, reviewer].map((each) => ({ key: each.sessionId, kind: 'agent', agent: each })), order: ['chat', 'builder', 'reviewer'], view, shown: chat, active: view ?? 'chat', from, pick, keysRef: { current: undefined } } as unknown as Args[1];
  const paneRow = { of: 'chat', agents: [], agentOn: undefined, showing: undefined, ...does, ...panes } as unknown as PaneRow;
  let split!: ReturnType<typeof usePopUpSplit>;
  const Row = () => {
    split = usePopUpSplit({ agents: [chat, builder, reviewer, other], popped, none }, row, { active: view ?? 'chat', select: tabSelect } as unknown as Args[2], paneRow);
    return null;
  };
  renderToStaticMarkup(createElement(Row));
  return split;
}

const beside = (agentOn?: string) => ({ agents: ['builder'], agentOn, showing: ['session:agent:builder', 'own'] });

describe('one agent shown', () => {
  it('swaps the body to the agent picked, and offers the others to open beside', () => {
    const split = splitOf();
    split.select('builder');
    expect(tabSelect).toHaveBeenCalledExactlyOnceWith('builder');
    expect(split.live).toBe(false);
    expect(split.beside.map((each) => each.id)).toEqual(['builder', 'reviewer', 'other']);
    split.beside[0]!.onSelect();
    expect(does.openBeside).toHaveBeenCalledExactlyOnceWith('builder');
  });

  it('takes nothing from the panes of the agent shown before it', () => {
    const split = splitOf({ panes: { of: 'reviewer', ...beside('builder') } });
    expect(split.live).toBe(false);
    expect(split.beside).toEqual([]);
    expect(split.active).toBe('chat');
  });

  it("is not split by a shell beside it", () => {
    expect(splitOf({ panes: { showing: ['own', 'shell:s1'] } }).live).toBe(false);
  });
});

describe('another agent beside', () => {
  it('has the tab of the one with the keyboard on, or the view over both', () => {
    expect(splitOf({ panes: beside('builder') })).toMatchObject({ live: true, active: 'builder', shown: ['chat', 'builder'], beside: [] });
    expect(splitOf({ panes: beside() }).active).toBe('chat');
    expect(splitOf({ panes: beside('builder'), view: 'board' }).active).toBe('board');
  });

  it('gives the keyboard to an agent already in a side, and opens any other in the side last used', () => {
    const split = splitOf({ panes: beside() });
    split.select('builder');
    split.select('chat');
    split.select('reviewer');
    expect(does.select.mock.calls).toEqual([['session:agent:builder'], ['own']]);
    expect(does.openHere).toHaveBeenCalledExactlyOnceWith('reviewer');
    expect(tabSelect).not.toHaveBeenCalled();
  });

  it('leaves the view over them first', () => {
    splitOf({ panes: beside(), view: 'board' }).select('builder');
    expect(pick).toHaveBeenCalledExactlyOnceWith('chat');
    expect(does.select).toHaveBeenCalledExactlyOnceWith('session:agent:builder');
  });

  it('brings a helper in a window of its own forward, and opens a view over them, as with one side', () => {
    const split = splitOf({ panes: beside(), popped: ['reviewer'] });
    split.select('reviewer');
    split.select('board');
    expect(tabSelect.mock.calls).toEqual([['reviewer'], ['board']]);
  });

  it('closes one side from its menu, and every other agent as the split ends', () => {
    const split = splitOf({ panes: { ...beside(), agents: ['builder', 'other'] } });
    expect(split.menuOf(chat, NO_HOOKS).closeSide).toBeUndefined();
    split.menuOf(builder, NO_HOOKS).closeSide?.();
    expect(does.close.mock.calls).toEqual([['session:agent:builder']]);
    does.close.mockClear();
    split.end();
    expect(does.close.mock.calls).toEqual([['session:agent:builder'], ['session:agent:other']]);
  });
});

describe('an agent behind another tab of its pane', () => {
  const behind = { agents: ['builder'], agentOn: undefined, showing: ['shell:s1', 'own'] };

  it('is no side, so nothing grows for it, and its tab still brings it forward, drags it and closes it', () => {
    const split = splitOf({ panes: behind });
    expect(split).toMatchObject({ live: false, active: 'chat', shown: ['chat'] });
    split.select('builder');
    expect(does.select).toHaveBeenCalledExactlyOnceWith('session:agent:builder');
    expect(split.dragOf('builder')).toBe('drag of session:agent:builder');
    split.menuOf(builder, NO_HOOKS).closeSide?.();
    expect(does.close).toHaveBeenCalledExactlyOnceWith('session:agent:builder');
  });

  it("leaves the row's own picks as with one side", () => {
    splitOf({ panes: behind }).select('reviewer');
    expect(tabSelect).toHaveBeenCalledExactlyOnceWith('reviewer');
  });
});

describe('what the row gives the panes', () => {
  it("fills a side left empty with the agent on before, or the row's first, never the one shown or one popped out", () => {
    expect(splitOf({ from: 'reviewer' }).agentRow.fill).toBe('reviewer');
    expect(splitOf().agentRow.fill).toBe('builder');
    expect(splitOf({ from: 'builder', popped: ['builder'] }).agentRow).toMatchObject({ agents: ['reviewer'], popped: ['builder'], fill: 'reviewer' });
  });

  it('offers no agent to open beside where there is no split', () => {
    expect(splitOf().beside).not.toEqual([]);
    expect(splitOf({ none: true }).beside).toEqual([]);
  });

  it('drags an agent as its own tab, one in a side as that side has it, and one popped out not at all', () => {
    const split = splitOf({ panes: beside(), popped: ['reviewer'] });
    expect(split.dragOf('chat')).toEqual(rowAgentDrag('chat'));
    expect(split.dragOf('builder')).toBe('drag of session:agent:builder');
    expect(split.dragOf('reviewer')).toBeUndefined();
  });
});
