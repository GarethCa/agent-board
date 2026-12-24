import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimulatorDevice } from '@agent-board/daemon/protocol';
import type { SimulatorTileState } from '../board/items/simulator-tile';
import type * as OnBoard from '../board/items/simulators-on-board';
import { ToastProvider } from '../ui';
import { SimulatorAwayPane, SimulatorPane, simulatorStripTab, SimulatorTab } from './SimulatorTab';

/** The phone, out on the board from the huddle h1. */
vi.mock('../board/items/simulators-on-board', async (original) => {
  const real = await original<typeof OnBoard>();
  const out = [{ itemId: 'i1', udid: 'pro', deviceName: 'iPhone 17 Pro', huddle: 'h1' }];
  return { ...real, useSimulatorsAway: (owner: string | undefined) => real.awayFrom(owner, out), useSimulatorsOnBoard: (huddle: string | undefined) => out.filter((each) => each.huddle === huddle) };
});

const nothing = () => {};
const device = { udid: 'pro', name: 'iPhone 17 Pro', runtime: 'iOS 26.1', state: 'booted' } as SimulatorDevice;
const live: SimulatorTileState = { kind: 'live', device, url: 'screen.png' };
const pane = (state: SimulatorTileState, { split = false, using = false, onPutOnBoard }: { split?: boolean; using?: boolean; onPutOnBoard?: () => void } = {}) =>
  renderToStaticMarkup(
    createElement(SimulatorPane, {
      label: 'iPhone 17 Pro',
      driver: 'Builder',
      split,
      focused: false,
      onSplit: nothing,
      onUnsplit: nothing,
      onPutOnBoard,
      view: {
        state,
        actions: { pick: nothing, boot: nothing, retry: nothing, tryLive: async () => {} },
        screen: true,
        phone: { focused: using, keyboard: true, deviceHub: false, actions: { home: nothing, rotate: nothing, screenshot: nothing, keyboard: nothing } },
      },
    }),
  );
const status = (html: string) => /<span class="simulator-status".*?<\/span>/.exec(html)?.[0] ?? '';

describe("a simulator's tab", () => {
  it('has the dot while its screen is live only, and an eye while it is view only', () => {
    expect(status(pane(live))).toMatch(/<i aria-hidden="true"><\/i>Live/);
    const viewOnly = status(pane({ kind: 'view-only', device, why: 'stopped', still: null }));
    expect(viewOnly).toMatch(/lucide-eye.*View only/);
    expect(viewOnly).not.toContain('<i ');
    expect(status(pane({ kind: 'broken', device }))).toMatch(/data-tone="problem">No screen/);
  });

  it('says its iOS version and who drove it last, in a tooltip while the line says where typing goes', () => {
    expect(pane(live)).toContain('>iOS 26.1 · Builder drove it last</span>');
    const using = pane(live, { using: true });
    expect(using).toContain('Typing goes to the phone · Esc lets go');
    expect(using).toContain('title="iOS 26.1 · Builder drove it last"');
  });

  it('offers Split over the chat, and Unsplit beside it', () => {
    expect(pane(live)).toMatch(/Split<\//);
    expect(pane(live, { split: true })).toMatch(/Unsplit<\//);
  });

  it("has a ⋯ menu only where it has a huddle's tile to go beside", () => {
    expect(pane(live)).not.toContain('More for iPhone 17 Pro');
    expect(pane(live, { onPutOnBoard: nothing })).toContain('More for iPhone 17 Pro');
  });
});

describe('a simulator on the board', () => {
  it('leaves its tab dimmed, with no live dot though the device is on', () => {
    const [here, away] = [simulatorStripTab('simulator:pro', 'iPhone 17 Pro', device), simulatorStripTab('simulator:pro', 'iPhone 17 Pro', device, true)];
    expect(here).toMatchObject({ away: false, live: true });
    expect(away).toMatchObject({ away: true, live: false, title: 'iPhone 17 Pro is on the board' });
  });

  it('says where it went, with Show it and Bring back, and draws no screen', () => {
    const html = renderToStaticMarkup(createElement(SimulatorAwayPane, { name: 'iPhone 17 Pro', onShow: nothing, onBringBack: nothing }));
    expect(html).toContain('iPhone 17 Pro is on the board');
    expect(html).toMatch(/Show it<\//);
    expect(html).toMatch(/Bring back<\//);
    // Neither is the one to press: the phone is fine where it is.
    expect(html).not.toContain('data-variant="primary"');
    expect(html).not.toContain('simulator-screen');
  });

  it('has no Bring back while its device is off, and says why', () => {
    const away = (off: boolean) => renderToStaticMarkup(createElement(SimulatorAwayPane, { name: 'iPhone 17 Pro', off, onShow: nothing, onBringBack: nothing }));
    expect(away(true)).toContain('It is off: boot it there to bring it back.');
    expect(away(true).match(/disabled=""/g)).toHaveLength(1);
    expect(away(false)).not.toContain('disabled=""');
  });
});

describe("a simulator's tab while its phone is on the board from one huddle", () => {
  afterEach(() => vi.unstubAllGlobals());

  const tab = (owner: string | undefined, udid = 'pro') =>
    renderToStaticMarkup(createElement(ToastProvider, null, createElement(SimulatorTab, { udid, owner, visible: true, label: 'iPhone 17 Pro', driver: undefined, split: false, focused: false, onSplit: nothing, onUnsplit: nothing })));

  it("says so in every huddle's pop-up, and shows its screen in none", () => {
    for (const huddle of ['h1', 'h2']) {
      expect(tab(huddle)).toContain('data-testid="simulator-away"');
      expect(tab(huddle)).not.toContain('data-simulator=');
    }
  });

  it("shows its screen in a window that is no agent's, as another phone's tab does", () => {
    vi.stubGlobal('document', { visibilityState: 'visible' });
    expect(tab(undefined)).toContain('data-simulator="pro"');
    expect(tab('h1', 'air')).toContain('data-simulator="air"');
  });
});
