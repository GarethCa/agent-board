// Where a pick in ⌘K goes, by what its keys ask for (`enterAsks`) and where it was pressed: the board window's switcher
// and a popped-out window's, each drawn with the panel stood in for, to call what it is given.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, Board, Shell, Zone } from '@agent-board/daemon/protocol';
import type { PickAsks, SpotlightPlace, SpotlightProps } from './Spotlight';
import type { BoardContext } from './board-spotlight';
import type { BoardSubject } from './spotlight-results';
import { agentTitle } from '../board/use-board-windows';
import type { WindowTarget } from '../../../preload/api';

const { asked, state } = vi.hoisted(() => ({
  asked: [] as unknown[][],
  state: { agents: [] as unknown[], windows: [] as { id: string; kind: string; placement: string }[], tileThere: true, clickOpens: 'popup', panel: undefined as unknown },
}));
/** A stand-in that notes its call, and answers `answer`. */
const notes = vi.hoisted(() => (name: string, answer: () => unknown = () => true) => (...args: unknown[]) => {
  asked.push([name, ...args]);
  return answer();
});

vi.mock('./Spotlight', async (original) => ({
  ...(await original<typeof import('./Spotlight')>()),
  Spotlight: (props: unknown) => {
    state.panel = props;
    return null;
  },
}));
vi.mock('../board/commands', () => ({
  useBoardCommands: () => ({
    showTile: notes('showTile', () => state.tileThere),
    openTile: notes('openTile'),
    popUpIn: notes('popUpIn'),
    closePopUp: notes('closePopUp'),
    uncover: notes('uncover'),
    openSurface: notes('openSurface'),
    showZone: notes('showZone'),
    opensBeside: () => true,
    canStartAgent: () => false,
  }),
}));
vi.mock('../board/view-settings', () => ({ useViewSettings: () => ({ clickOpens: state.clickOpens }) }));
vi.mock('../windows/SessionWindows', () => ({
  useSessionWindows: () => ({ windows: state.windows, show: notes('show'), switchTo: notes('switchTo'), close: notes('close') }),
}));
vi.mock('./huddle-items', () => ({ useHuddleItems: () => [] }));
vi.mock('../session/tab-request', () => ({ requestTab: notes('requestTab') }));
vi.mock('../windows/use-live-lists', () => ({ useLiveLists: () => ({ agents: state.agents, shells: [], zones: [], listed: true }) }));

const { BoardSpotlight } = await import('./BoardSpotlight');
const { PopOutSpotlight } = await import('../windows/PopOutSpotlight');
const { ToastProvider } = await import('../ui');

const here = { id: 'here', name: 'Here' } as Board;
const other = { id: 'other', name: 'Other' } as Board;
const PR_URL = 'https://github.com/acme/app/pull/7';
const agentOn = (boardId: string): BoardSubject => ({ kind: 'agent', agent: { sessionId: 'moss', name: 'Moss', zoneId: null, boardId, pullRequests: [{ url: PR_URL }], pushedPullRequests: [] } as unknown as Agent });
const moss = agentOn('here');
const mossAgent = (moss as { agent: Agent }).agent;
const shell: BoardSubject = { kind: 'shell', shell: { id: 'sh', name: 'Shell', zoneId: null, boardId: 'here' } as Shell };
const pr = { kind: 'pr', pr: { repo: 'acme/app', number: 7 } } as BoardSubject;
const page = { kind: 'web', url: 'https://example.com' } as BoardSubject;
const mossTile = { kind: 'agent', id: 'moss' };
/** The board going to Moss's tile, the focus left alone. */
const toMoss = ['showTile', mossTile];

beforeEach(() => {
  asked.length = 0;
  state.windows = [];
  state.tileThere = true;
  state.clickOpens = 'popup';
  state.agents = [mossAgent];
});
afterEach(() => vi.unstubAllGlobals());

/** The names of what was asked for, in order. */
const names = () => asked.map(([name]) => name);

describe('a pick in the board window’s ⌘K', () => {
  const pick = (context: BoardContext, subject: BoardSubject, asks: PickAsks) => {
    drawn();
    return (state.panel as SpotlightProps<BoardContext>).onPick(context, subject, asks);
  };
  const drawn = () => {
    const board = createElement(BoardSpotlight, { agents: state.agents as Agent[], shells: [], zones: [] as Zone[], board: here, boards: [here, other], onOpenBoard: notes('onOpenBoard'), onNewBoard: () => {}, onPauseBoard: () => {} });
    renderToStaticMarkup(createElement(ToastProvider, null, board));
  };
  const onBoard: BoardContext = { kind: 'board' };
  const views: BoardContext[] = [{ kind: 'window', id: 'fern' }, { kind: 'popup', id: 'fern' }, { kind: 'expanded', nodeId: 'agent:fern', id: 'fern' }];

  it('for its tile, flies there from the board and from every view, and gets the view out of the way', () => {
    for (const context of [onBoard, ...views]) {
      asked.length = 0;
      expect(pick(context, moss, 'board')).toBe(true);
      expect(asked).toEqual([['showTile', mossTile, { focus: true }], ['uncover']]);
    }
    asked.length = 0;
    pick(views[0]!, shell, 'board');
    expect(asked[0]).toEqual(['showTile', { kind: 'shell', id: 'sh' }, { focus: true }]);
  });

  it('for its tile, leaves the view where it is when the board has no such tile', () => {
    state.tileThere = false;
    expect(pick(views[1]!, moss, 'board')).toBe(false);
    expect(names()).toEqual(['showTile']);
  });

  it('brings a minimised window back for its view, an agent’s too, not the pop-up; the pop-up it is picked in closes', () => {
    state.windows = [{ id: 'sh', kind: 'shell', placement: 'docked' }, { id: 'moss', kind: 'session', placement: 'docked' }];
    const [, inPopUp, inTile] = views as [BoardContext, BoardContext, BoardContext];
    for (const subject of [shell, moss]) {
      for (const context of [onBoard, inTile, inPopUp]) {
        asked.length = 0;
        pick(context, subject, 'view');
        expect(names()).toEqual([...(context === inPopUp ? ['closePopUp'] : []), 'show', 'showTile']);
      }
      asked.length = 0;
      pick(onBoard, subject, 'board');
      expect(names()).toEqual(['showTile', 'uncover']);
    }
    // The session window ⌘K was pressed in switches to it, taking it out of the dock.
    asked.length = 0;
    pick(views[0]!, moss, 'view');
    expect(names()).toEqual(['switchTo', 'showTile']);
  });

  it('goes to the tile of the agent whose pull request it is, but not from an expanded tile it opens in, nor for a page', () => {
    pick(onBoard, pr, 'view');
    expect(names()).toEqual(['openSurface', 'showTile']);
    asked.length = 0;
    pick(views[2]!, pr, 'view');
    pick(views[0]!, page, 'view');
    expect(names()).toEqual(['requestTab', 'requestTab']);
  });

  it('goes to the tile of the session the view shows already, which opens nothing', () => {
    drawn();
    (state.panel as SpotlightProps<BoardContext>).onPickCurrent(moss);
    expect(asked).toEqual([toMoss]);
  });

  it('opens the view though the board has no such tile', () => {
    state.tileThere = false;
    expect(pick(onBoard, moss, 'view')).toBe(true);
    expect(names()).toEqual(['openTile', 'showTile']);
  });

  it('for its view, opens it from the board and an expanded tile, and shows it in the window or pop-up ⌘K was pressed in', () => {
    const [inWindow, inPopUp, inTile] = views as [BoardContext, BoardContext, BoardContext];
    for (const context of [onBoard, inTile]) {
      asked.length = 0;
      pick(context, moss, 'view');
      expect(asked).toEqual([['openTile', mossTile], toMoss]);
    }
    asked.length = 0;
    pick(inWindow, moss, 'view');
    expect(asked).toEqual([['switchTo', 'fern', { kind: 'session', id: 'moss', title: agentTitle(mossAgent) }], toMoss]);
    asked.length = 0;
    pick(inPopUp, moss, 'view');
    expect(asked).toEqual([['popUpIn', mossTile], toMoss]);
  });

  it('for its view, brings a popped-out session forward from a view, which stays as it was', () => {
    state.windows = [{ id: 'moss', kind: 'session', placement: 'popped' }];
    for (const context of [views[0]!, views[2]!]) {
      asked.length = 0;
      pick(context, moss, 'view');
      expect(names()).toEqual(['show', 'showTile']);
    }
  });

  it('beside, opens a tab beside in the view, and a pull request beside the agent selected on the board', () => {
    for (const subject of [moss, pr]) {
      asked.length = 0;
      pick(views[0]!, subject, 'beside');
      expect(asked).toEqual([['requestTab', 'fern', expect.anything(), { beside: true }], toMoss]);
    }
    asked.length = 0;
    pick(onBoard, pr, 'beside');
    expect(asked).toEqual([['openSurface', { kind: 'pr', repo: 'acme/app', number: 7 }, true], toMoss]);
  });

  it('moves nothing for a pull request opened beside in the tile the click setting expands', () => {
    state.clickOpens = 'expand';
    pick(onBoard, pr, 'beside');
    expect(names()).toEqual(['openSurface']);
  });

  it('keeps the window a pull request opened in over the board of its agent, when that is another', () => {
    state.agents = [(agentOn('other') as { agent: Agent }).agent];
    for (const asks of ['view', 'beside'] as const) {
      asked.length = 0;
      pick(views[0]!, pr, asks);
      expect(asked).toEqual([['requestTab', 'fern', expect.anything(), { beside: asks === 'beside' }], ['onOpenBoard', other, { keepWindow: true }]]);
    }
    asked.length = 0;
    pick(onBoard, pr, 'beside');
    expect(asked[1]).toEqual(['onOpenBoard', other, { keepWindow: true }]);
    // From the board it opens in its agent's window, once that board is shown.
    asked.length = 0;
    pick(onBoard, pr, 'view');
    expect(asked).toEqual([['onOpenBoard', other]]);
  });

  it('on another board, shows that board first, the view out of the way only for the tile', () => {
    pick(views[1]!, agentOn('other'), 'board');
    expect(asked).toEqual([['uncover'], ['onOpenBoard', other]]);
    asked.length = 0;
    pick(views[1]!, agentOn('other'), 'view');
    expect(asked).toEqual([['closePopUp'], ['onOpenBoard', other]]);
    asked.length = 0;
    pick(onBoard, agentOn('other'), 'view');
    expect(asked).toEqual([['onOpenBoard', other]]);
  });
});

describe('a pick in a popped-out window’s ⌘K', () => {
  const drawn = (target: WindowTarget) => {
    vi.stubGlobal('window', { agentBoard: { windows: { requestBoard: notes('requestBoard'), switchPopOut: notes('switchPopOut', () => Promise.resolve('switched')) } } });
    renderToStaticMarkup(createElement(PopOutSpotlight, { target, popped: [], onSwitched: notes('onSwitched') }));
    return state.panel as SpotlightProps<WindowTarget>;
  };
  const fern: WindowTarget = { kind: 'session', id: 'fern', title: 'Fern' };
  const tabs: WindowTarget = { kind: 'tabs', id: 't', title: 'Page' };
  const target = { kind: 'session', id: 'moss', title: agentTitle(mossAgent) };
  /** The board going to Moss's tile behind this window. */
  const follows = ['requestBoard', { kind: 'follow', target }];

  it('for its tile, asks the board’s window for it and leaves this one as it is', () => {
    for (const from of [fern, tabs]) {
      asked.length = 0;
      expect(drawn(from).onPick(from, moss, 'board')).toBe(true);
      expect(asked).toEqual([['requestBoard', { kind: 'tile', target }]]);
    }
  });

  it('for its view, switches this window, or opens it from a window of tabs, which says so', async () => {
    expect(await drawn(fern).onPick(fern, moss, 'view')).toBe(true);
    expect(names()).toEqual(['requestBoard', 'switchPopOut', 'onSwitched']);
    expect(asked[0]).toEqual(follows);
    asked.length = 0;
    drawn(tabs).onPick(tabs, moss, 'view');
    expect(asked).toEqual([['requestBoard', { kind: 'open', target }]]);
    const modes = [fern, tabs].map((from) => (drawn(from).placeOf(null) as SpotlightPlace<WindowTarget>).mode);
    expect(modes).toEqual(['switch', 'open']);
  });

  it('beside, opens a tab beside here', () => {
    drawn(fern).onPick(fern, moss, 'beside');
    expect(asked).toEqual([['requestTab', 'fern', expect.anything(), { beside: true }], follows]);
  });

  it('has the board follow a pull request to its agent’s tile, and the session shown here already', () => {
    drawn(fern).onPick(fern, pr, 'view');
    expect(names()).toEqual(['requestTab', 'requestBoard']);
    expect(asked[1]).toEqual(follows);
    asked.length = 0;
    drawn(fern).onPick(fern, page, 'view');
    expect(names()).toEqual(['requestTab']);
    asked.length = 0;
    drawn(fern).onPickCurrent(moss);
    expect(asked).toEqual([follows]);
  });
});
