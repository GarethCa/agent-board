import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { placeSurface, reconcileWindow, singlePane, surfaceKey, windowPanes, type Surface } from '@agent-board/daemon/window-layout';
import { lastSideLeft } from '../board/popup-tab-row';
import { agentOfSurface, agentSurface, drawnLayout } from './dropped-layout';
import { asksForKeys, keysAfter, useFocusRequest } from './focus-request';

const off = { on: false, split: true };
const on = { on: true, split: true };

const own: Surface = { kind: 'own' };
const moss = agentSurface('moss');
const shell: Surface = { kind: 'shell', shellId: 's1' };
const page: Surface = { kind: 'review-page', sessionId: 'fern', repo: 'acme/app', number: 1 };
const phone: Surface = { kind: 'simulator', udid: 'u1' };
const newId = () => 'new';

/** What an agent's screen does as `went`, the side beside its own chat, closes: `popped` leaves it saved and not drawn. */
function closes({ went, popped = false, keyboard, view, closed }: { went: Surface; popped?: boolean; keyboard: 'in it' | 'in the chat' | 'elsewhere'; view: boolean; closed?: string }) {
  const alone = singlePane([own]);
  const split = placeSurface(alone, went, { pane: windowPanes(alone)[0]!.id, edge: 'right' }, newId);
  const after = popped ? drawnLayout(split, [agentOfSurface(went)!]) : reconcileWindow(split, [own], { newId });
  const typedIn = keyboard === 'in the chat' ? own : went;
  const { held, swaps } = keysAfter(
    { screen: 'agent:fern', tab: surfaceKey(typedIn), given: 1, agent: typedIn === own || agentOfSurface(typedIn) !== undefined },
    { screen: 'agent:fern', given: 1, tabs: windowPanes(after).flatMap((pane) => pane.tabs.map(surfaceKey)), inside: keyboard !== 'elsewhere' && !view, covered: view, closed },
  );
  const asks = asksForKeys({ on: typedIn === own, split: true }, { on: !held, split: held });
  return { chat: held ? 'nobody has it' : asks ? 'asks' : 'keeps it', swaps };
}

describe('a side that closes without the user closing it', () => {
  const causes = [
    ['an agent removed', { went: moss }],
    ['an agent popped out', { went: moss, popped: true }],
    ['a shell exited', { went: shell }],
    ['a review page cleared', { went: page }],
    ['a simulator turned off', { went: phone }],
  ] as const;

  it.each(causes)('%s: asks for no keyboard that was not in it, on the board, in a note or in the header', (_, side) => {
    expect(closes({ ...side, keyboard: 'elsewhere', view: false })).toEqual({ chat: 'nobody has it', swaps: false });
  });

  it.each(causes)('%s: leaves the keyboard in the chat, when it was there', (_, side) => {
    expect(closes({ ...side, keyboard: 'in the chat', view: false })).toEqual({ chat: 'keeps it', swaps: true });
  });

  it.each(causes)("%s: hands on the keyboard that was in it, but never an agent's", (_, side) => {
    const agents = side.went === moss;
    expect(closes({ ...side, keyboard: 'in it', view: false })).toEqual(agents ? { chat: 'nobody has it', swaps: false } : { chat: 'asks', swaps: true });
  });

  it.each(causes)('%s: keeps a view that is on, no agent taking the keyboard', (_, side) => {
    for (const keyboard of ['in it', 'in the chat'] as const) {
      const { swaps } = closes({ ...side, keyboard, view: true });
      expect(swaps).toBe(false);
      expect(lastSideLeft('moss', { view: 'board', keys: swaps })).toEqual({ under: 'moss' });
    }
  });

  it('gives its place to the tab dropped under it, a view or an agent, and to no other', () => {
    for (const id of ['moss', 'board']) expect(lastSideLeft(id, { view: 'activity', keys: true, uncovers: true })).toEqual({ keys: true });
    expect(lastSideLeft('board', { view: 'activity', keys: true })).toBeUndefined();
    expect(lastSideLeft('board', { view: undefined, keys: true })).toEqual({ keys: true });
  });

  it('is told from one closed by hand, which hands it on from wherever it was closed', () => {
    expect(closes({ went: shell, keyboard: 'elsewhere', view: false, closed: 'shell:s1' })).toEqual({ chat: 'asks', swaps: true });
    expect(closes({ went: shell, keyboard: 'elsewhere', view: false, closed: 'shell:s2' }).chat).toBe('nobody has it');
  });
});

describe('the keyboard nobody has', () => {
  const had = { screen: 'agent:fern', tab: 'moss', given: 2, agent: true, held: true };
  const now = { screen: 'agent:fern', given: 2, tabs: ['own'], inside: true, covered: false, closed: undefined };

  it('stays so as the tab comes back, until a side is given it by hand', () => {
    expect(keysAfter(had, now).held).toBe(true);
    expect(keysAfter(had, { ...now, tabs: ['own', 'moss'] }).held).toBe(true);
    expect(keysAfter(had, { ...now, given: 3 }).held).toBe(false);
  });

  it("is no other agent's screen's", () => {
    expect(keysAfter(had, { ...now, screen: 'agent:ivy' }).held).toBe(false);
  });

  it('is not asked for by a layout first read, whose agent has it only if the screen did', () => {
    expect(keysAfter(undefined, { ...now, inside: false })).toEqual({ held: false, swaps: false });
    expect(keysAfter(undefined, now)).toEqual({ held: false, swaps: true });
  });
});

describe('when a message box asks for the keyboard', () => {
  it('is as its side is given it, or as the last other side closes', () => {
    expect(asksForKeys(off, on)).toBe(true);
    expect(asksForKeys(off, { on: true, split: false })).toBe(true);
  });

  it('is not while it has it already, nor with one side all along', () => {
    expect(asksForKeys(on, on)).toBe(false);
    expect(asksForKeys(on, { on: true, split: false })).toBe(false);
    expect(asksForKeys({ on: false, split: false }, { on: true, split: false })).toBe(false);
  });

  it('is not as a saved split is drawn, unless the screen opens with the keyboard', () => {
    const first = (opening: boolean) => {
      const Box = () => useFocusRequest(on, opening);
      return renderToStaticMarkup(createElement(Box));
    };
    expect(first(false)).toBe('0');
    expect(first(true)).toBe('1');
  });
});
