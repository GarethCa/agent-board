import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { keysAfter } from '../../session/focus-request';
import { ACTIVITY_TAB, BOARD_TAB, type PopUpView } from '../agent-popup';
import { usePopUpRow } from './use-agent-view-row';

type Row = ReturnType<typeof usePopUpRow>;

const fern = { sessionId: 'fern', name: 'Fern', zoneId: 'z1', endedAt: null } as Agent;
const views = [BOARD_TAB, ACTIVITY_TAB].map((key) => ({ key, label: key })) as PopUpView[];

/** Fern's row after `acts`, one a render; `gone` has its views go by themselves after them. */
function rowAfter(acts: readonly ((row: Row) => void)[], gone = false) {
  let row!: Row;
  let done = 0;
  const Rows = () => {
    row = usePopUpRow({ own: fern, helpers: [], views: gone && done === acts.length ? [] : views, popped: [], on: undefined, openAtFirst: [], huddle: true, onPopped: vi.fn(), root: { current: null } });
    const act = acts[done];
    if (act !== undefined) {
      done += 1;
      act(row);
    }
    return null;
  };
  renderToStaticMarkup(createElement(Rows));
  return row;
}

const openBoard = (row: Row) => row.pick(BOARD_TAB);

/** Whether nobody has the keyboard once the row is `row`, the agent typed to having gone while its view was on. */
const held = (row: Row) =>
  keysAfter(
    { screen: 'agent:fern', tab: 'session:agent:moss', given: 0, agent: true, held: true },
    { screen: 'agent:fern', tabs: ['own'], given: row.viewsLeft, inside: false, covered: row.view !== undefined, closed: undefined },
  ).held;

describe('the agent typed to gone while a view is on', () => {
  it.each([
    ["the agent's tab or its number", (row: Row) => row.pick('fern')],
    ['the ×', (row: Row) => void row.close(BOARD_TAB)],
    ['going back', (row: Row) => row.back()],
  ])('gives the keyboard to the side shown as the user leaves the view by %s', (_, leave) => {
    const row = rowAfter([openBoard, leave]);
    expect(row.view).toBeUndefined();
    expect(held(row)).toBe(false);
  });

  it('gives it to nobody while the view stays on, or goes on to another', () => {
    expect(rowAfter([openBoard]).view).toBe(BOARD_TAB);
    expect(held(rowAfter([openBoard]))).toBe(true);
    const other = rowAfter([openBoard, (row) => row.pick(ACTIVITY_TAB)]);
    expect(other.view).toBe(ACTIVITY_TAB);
    expect(held(other)).toBe(true);
  });

  it('gives it to nobody as the view goes by itself', () => {
    const row = rowAfter([openBoard], true);
    expect(row.view).toBeUndefined();
    expect(held(row)).toBe(true);
  });
});
