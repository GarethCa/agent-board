import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentOpenRoute, answerHuddle, memberDoubleClick, memberTileTip, clickOpensFrom, defaultClickOpens, doubleClickAgentTile, OPEN_TILE_WINDOW_PATH, openAgentTile, tileOpenAction } from './click-opens';
import { expandTile, keptOnBoard } from './expanded';

describe('the click setting', () => {
  it('opens the pop-up unless another choice was saved', () => {
    expect(clickOpensFrom(null)).toBe('popup');
    expect(clickOpensFrom('popup')).toBe('popup');
    expect(clickOpensFrom('window')).toBe('window');
    expect(clickOpensFrom('expand')).toBe('expand');
    expect(clickOpensFrom('maximised')).toBe('maximised');
    expect(clickOpensFrom('sideways')).toBe('popup');
    expect(clickOpensFrom({ expand: true })).toBe('popup');
  });

  it('takes the default from the window it opens in, when that names one', () => {
    expect(defaultClickOpens('?clickOpens=window')).toBe('window');
    expect(defaultClickOpens('?clickOpens=sideways')).toBe('popup');
    expect(defaultClickOpens('')).toBe('popup');
    expect(clickOpensFrom(null, 'window')).toBe('window');
    expect(clickOpensFrom('expand', 'window')).toBe('expand');
  });
});

describe('what opening a tile does', () => {
  it("opens an agent's pop-up by default", () => {
    expect(tileOpenAction('popup', { hasWindow: true, agent: true })).toBe('popup');
  });

  it("opens a shell's window under the pop-up setting: the pop-up is an agent's", () => {
    expect(tileOpenAction('popup', { hasWindow: true, agent: false })).toBe('window');
  });

  it('opens the session window with that setting', () => {
    expect(tileOpenAction('window', { hasWindow: true, agent: true })).toBe('window');
  });

  it('opens the session window under the Maximised setting too: the window is what maximises', () => {
    expect(tileOpenAction('maximised', { hasWindow: true, agent: true })).toBe('window');
    expect(tileOpenAction('maximised', { hasWindow: false, agent: false })).toBe('expand');
  });

  it('expands in place with the setting changed', () => {
    expect(tileOpenAction('expand', { hasWindow: true, agent: true })).toBe('expand');
  });

  it("expands an external session's tile, which has no session window", () => {
    expect(tileOpenAction('popup', { hasWindow: false, agent: false })).toBe('expand');
    expect(tileOpenAction('window', { hasWindow: false, agent: false })).toBe('expand');
  });
});

describe("opening an agent's tile", () => {
  const calls: string[] = [];
  const actions = {
    popUp: (agent: { sessionId: string }) => calls.push(`popUp ${agent.sessionId}`),
    openAgent: (agent: { sessionId: string }) => calls.push(`openAgent ${agent.sessionId}`),
    expand: (nodeId: string) => calls.push(`expand ${nodeId}`),
  };

  it('does what the setting says, once', () => {
    calls.length = 0;
    const agent = { sessionId: 's1' };
    openAgentTile('popup', actions, 'agent:s1', agent);
    openAgentTile('window', actions, 'agent:s1', agent);
    openAgentTile('maximised', actions, 'agent:s1', agent);
    openAgentTile('expand', actions, 'agent:s1', agent);
    expect(calls).toEqual(['popUp s1', 'openAgent s1', 'openAgent s1', 'expand agent:s1']);
  });

  it('says what it opened, for a caller with a tab or a Review to ask of it', () => {
    const agent = { sessionId: 's1' };
    expect((['popup', 'window', 'maximised', 'expand'] as const).map((setting) => openAgentTile(setting, actions, 'agent:s1', agent))).toEqual(['popup', 'window', 'window', 'expand']);
  });

  it('brings a tile pinned expanded forward, not into its window or pop-up, when opening it (Enter, ⌘K ⌘↵, a notification)', () => {
    expect(keptOnBoard('pinned', new Set(['pinned']), expandTile([], 'pinned'), OPEN_TILE_WINDOW_PATH)).toBe(true);
  });
});

describe("a double-click on an agent's tile", () => {
  const calls: string[] = [];
  const actions = {
    popUp: (agent: { sessionId: string }) => calls.push(`popUp ${agent.sessionId}`),
    openAgent: (agent: { sessionId: string }) => calls.push(`openAgent ${agent.sessionId}`),
    expand: (nodeId: string) => calls.push(`expand ${nodeId}`),
    openHuddleBoard: (sessionId: string) => calls.push(`board ${sessionId}`),
  };

  it("takes the user into a huddle's board while the huddle shows as one", () => {
    calls.length = 0;
    doubleClickAgentTile('popup', actions, 'agent:s1', { sessionId: 's1' }, { huddle: true, view: 'board' });
    expect(calls).toEqual(['board s1']);
  });

  it('opens it as the setting says otherwise: any agent, or a huddle shown as a card or a terminal', () => {
    calls.length = 0;
    doubleClickAgentTile('popup', actions, 'agent:s1', { sessionId: 's1' }, { huddle: false, view: 'board' });
    doubleClickAgentTile('expand', actions, 'agent:s1', { sessionId: 's1' }, { huddle: true, view: 'card' });
    doubleClickAgentTile('window', actions, 'agent:s1', { sessionId: 's1' }, { huddle: true, view: 'terminal' });
    expect(calls).toEqual(['popUp s1', 'expand agent:s1', 'openAgent s1']);
  });
});

describe("a double-click on a member of a huddle's board", () => {
  it('expands it where it stands when the setting says expand', () => {
    expect(memberDoubleClick('expand')).toBe('expand');
  });

  it('opens its session window under every other setting, as before', () => {
    for (const setting of ['popup', 'window', 'maximised'] as const) expect(memberDoubleClick(setting)).toBe('window');
  });

  it('says so in the tile\'s tooltip', () => {
    expect(memberTileTip('expand')).toBe('Double-click to expand it here');
    expect(memberTileTip('popup')).toBe('Double-click to open its session window');
  });
});

describe("a huddle's Answer", () => {
  const calls: string[] = [];
  const actions = {
    popUp: (agent: { sessionId: string }, _path?: undefined, on?: string) => calls.push(on === undefined ? `popUp ${agent.sessionId}` : `popUp ${agent.sessionId} on ${on}`),
    openAgent: (agent: { sessionId: string }) => calls.push(`openAgent ${agent.sessionId}`),
    expand: (nodeId: string) => calls.push(`expand ${nodeId}`),
  };
  const chat = { sessionId: 'chat' };
  const helper = { sessionId: 'builder' };

  it('opens the pop-up on the helper that asks, under the pop-up setting', () => {
    calls.length = 0;
    answerHuddle('popup', actions, 'agent:chat', chat, helper);
    expect(calls).toEqual(['popUp chat on builder']);
  });

  it('opens the pop-up on its chat when the chat is the one that asks', () => {
    calls.length = 0;
    answerHuddle('popup', actions, 'agent:chat', chat, chat);
    expect(calls).toEqual(['popUp chat']);
  });

  it("opens the asker's session window under the window settings, and expands the huddle under the expand one", () => {
    calls.length = 0;
    answerHuddle('window', actions, 'agent:chat', chat, helper);
    answerHuddle('maximised', actions, 'agent:chat', chat, helper);
    answerHuddle('expand', actions, 'agent:chat', chat, helper);
    expect(calls).toEqual(['openAgent builder', 'openAgent builder', 'expand agent:chat']);
  });
});

describe('opening an agent from outside its tile', () => {
  it('goes where a double-click on its tile goes, under each setting', () => {
    const routes = (['popup', 'window', 'maximised', 'expand'] as const).map((setting) => agentOpenRoute(setting, { onHuddleBoard: false }));
    expect(routes).toEqual(['popup', 'window', 'window', 'expand']);
  });

  it("opens a helper shown on its huddle's board in its window there, under any setting", () => {
    for (const setting of ['popup', 'window', 'maximised', 'expand'] as const) expect(agentOpenRoute(setting, { onHuddleBoard: true })).toBe('huddle-window');
  });

  // Every other way in (a notification, Needs you, the sessions list, ⌘K ⌘↵, the cards, an Open button, a tab asked
  // for) goes through the board's one way in, which follows `agentOpenRoute`: a call of an agent's session window,
  // straight is one of these, each an explicit ask for the window or one that already goes the board's way.
  it("opens an agent's session window straight, or hands that on, only where it is asked for", () => {
    const allowed: Record<string, number> = {
      // The board's one way in: its window route, a helper on its huddle's board (and its huddle's board's own Open), and
      // one popped out brought forward.
      'board/Board.tsx': 4,
      // `openAgentTile`'s and a huddle's Answer's window route, under the window settings.
      'board/click-opens.ts': 2,
      // ⌥-click on a helper's tab: the window asked for. A helper out in its own window, brought forward.
      'board/agent-view/AgentView.tsx': 2,
      // ⋯'s Open window, under the expand setting.
      'board/menu-model.tsx': 1,
      // Open in its window, in the ⋯ of a member of a huddle's board, and of that member expanded there.
      'board/agent-menu.tsx': 1,
      'board/ExpandedTile.tsx': 1,
      // The board's own, which opens as set.
      'board/items/QueueGoThrough.tsx': 1,
      'board/items/QueueNode.tsx': 1,
      'board/items/CrewCardNode.tsx': 1,
      'board/items/StagesNode.tsx': 1,
      'board/items/WhiteboardNode.tsx': 1,
    };
    const root = fileURLToPath(new URL('..', import.meta.url));
    const found: Record<string, number> = {};
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      // A call, not a declaration of one (`openAgent(agent: Agent): void`), or one handed on (`onOpen={openAgent}`).
      const text = readFileSync(path, 'utf8');
      const calls = (text.match(/\bopenAgent\((?!\w+: )/g)?.length ?? 0) + (text.match(/(?:=\{|\w: )openAgent\b(?!\()/g)?.length ?? 0);
      if (calls > 0) found[relative(root, path)] = calls;
    }
    expect(found).toEqual(allowed);
  });
});
