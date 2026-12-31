import { beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'agent-board.session-views';
/** Where a build from before the views were kept by session kept the chats picked: read once, never written. */
const OLD_KEY = 'agent-board.chat-sessions';
let storage = new Map<string, string>();

describe('the view picked for a session', () => {
  beforeEach(() => {
    vi.resetModules();
    storage = new Map();
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  });

  it('is the terminal until the chat is picked, and per session', async () => {
    const { chosenView, setChosenView } = await import('./session-view');
    expect(chosenView('a')).toBe('terminal');
    setChosenView('a', 'chat');
    expect(chosenView('a')).toBe('chat');
    expect(chosenView('b')).toBe('terminal');
    setChosenView('a', 'terminal');
    expect(chosenView('a')).toBe('terminal');
  });

  it('reads the chats an older version kept as chats, and leaves them as they were for an older build', async () => {
    storage.set(OLD_KEY, JSON.stringify(['a']));
    const { chosenView, setChosenView } = await import('./session-view');
    expect(chosenView('a')).toBe('chat');
    expect(chosenView('b')).toBe('terminal');
    setChosenView('b', 'chat');
    expect(JSON.parse(storage.get(KEY)!)).toEqual({ a: 'chat', b: 'chat' });
    expect(storage.get(OLD_KEY)).toBe(JSON.stringify(['a']));
    // Once there are picks of its own, the old list is no longer read.
    storage.set(OLD_KEY, JSON.stringify(['c']));
    expect(chosenView('c')).toBe('terminal');
  });

  it('outlasts a reload', async () => {
    const first = await import('./session-view');
    first.setChosenView('a', 'chat');
    first.setChosenView('b', 'terminal');
    vi.resetModules();
    const second = await import('./session-view');
    expect(second.chosenView('a')).toBe('chat');
    expect(second.chosenView('b')).toBe('terminal');
  });

  it('is the terminal for no session', async () => {
    const { chosenView } = await import('./session-view');
    expect(chosenView(undefined)).toBe('terminal');
  });

  it('sees a pick another window made while nothing here was listening, and a write here keeps it', async () => {
    const { chosenView, forgetViewsExcept, setChosenView } = await import('./session-view');
    expect(chosenView('a')).toBe('terminal');
    // A pop-out picked the chat of "a"; no subscriber was mounted here.
    storage.set(KEY, JSON.stringify({ a: 'chat' }));
    expect(chosenView('a')).toBe('chat');
    setChosenView('b', 'chat');
    expect(JSON.parse(storage.get(KEY)!)).toEqual({ a: 'chat', b: 'chat' });
    // The pop-out puts "a" back on the terminal; this window's next write must not bring the chat back.
    storage.set(KEY, JSON.stringify({ a: 'terminal', b: 'chat' }));
    forgetViewsExcept(['a', 'b']);
    expect(chosenView('a')).toBe('terminal');
    expect(JSON.parse(storage.get(KEY)!)).toEqual({ a: 'terminal', b: 'chat' });
  });

  it("reads an older version's timeline, a second view of the conversation, as the chat", async () => {
    storage.set(KEY, JSON.stringify({ a: 'timeline', b: 'terminal' }));
    const { chosenView } = await import('./session-view');
    expect(chosenView('a')).toBe('chat');
    expect(chosenView('b')).toBe('terminal');
  });

  it('ignores what it cannot read', async () => {
    storage.set(KEY, JSON.stringify({ a: 'chat', b: 'sideways', c: 3 }));
    const { chosenView } = await import('./session-view');
    expect(chosenView('a')).toBe('chat');
    expect(chosenView('b')).toBe('terminal');
    expect(chosenView('c')).toBe('terminal');
  });

  it('tells its listeners of a change another window announces', async () => {
    const listeners = new Map<string, (event: { key: string | null }) => void>();
    vi.stubGlobal('window', { addEventListener: (type: string, listener: never) => listeners.set(type, listener), removeEventListener: (type: string) => listeners.delete(type) });
    const { onSessionViews } = await import('./session-view');
    const heard = vi.fn();
    const stop = onSessionViews(heard);
    listeners.get('storage')!({ key: 'something-else' });
    expect(heard).not.toHaveBeenCalled();
    listeners.get('storage')!({ key: KEY });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    expect(listeners.size).toBe(0);
  });

  it('forgets the sessions of deleted agents', async () => {
    const { chosenView, forgetViewsExcept, setChosenView } = await import('./session-view');
    setChosenView('kept', 'chat');
    setChosenView('deleted', 'chat');
    forgetViewsExcept(['kept', 'other']);
    expect(chosenView('kept')).toBe('chat');
    expect(chosenView('deleted')).toBe('terminal');
    expect(JSON.parse(storage.get(KEY)!)).toEqual({ kept: 'chat' });
  });

  it("keeps one pick for a huddle's whole pop-up, its chat's own pick until then, and forgets it with its chat", async () => {
    const { chosenView, forgetViewsExcept, popUpViewKey, setChosenView } = await import('./session-view');
    const huddle = popUpViewKey({ sessionId: 'chat' }, true);
    expect(popUpViewKey({ sessionId: 'lone' }, false)).toBe('lone');
    // Before a pick in the pop-up, it shows what its chat was last on, so nothing changes as it opens.
    setChosenView('chat', 'chat');
    expect(chosenView(huddle)).toBe('chat');
    setChosenView(huddle, 'terminal');
    expect(chosenView(huddle)).toBe('terminal');
    // Its helpers read the same pick, whatever each was on elsewhere: one switch flips every agent in it.
    setChosenView('helper', 'chat');
    expect(chosenView(popUpViewKey({ sessionId: 'chat' }, true))).toBe('terminal');
    // Its chat's own pick, in its pop-out, stays its own.
    expect(chosenView('chat')).toBe('chat');
    forgetViewsExcept(['chat']);
    expect(chosenView(huddle)).toBe('terminal');
    forgetViewsExcept([]);
    expect(JSON.parse(storage.get(KEY)!)).toEqual({});
  });

  it("moves its chat's pick into a huddle's pop-up once, as it first opens: later picks of the chat's own don't follow", async () => {
    const { adoptChatView, chosenView, popUpViewKey, setChosenView } = await import('./session-view');
    const huddle = popUpViewKey({ sessionId: 'chat' }, true);
    setChosenView('chat', 'chat');
    adoptChatView(huddle);
    expect(JSON.parse(storage.get(KEY)!)).toEqual({ chat: 'chat', [huddle]: 'chat' });
    setChosenView('chat', 'terminal');
    expect(chosenView(huddle)).toBe('chat');
    // Once moved, it is never moved again; a lone agent's key is its own, with nothing to move.
    adoptChatView(huddle);
    expect(chosenView(huddle)).toBe('chat');
    adoptChatView('lone');
    expect(chosenView('lone')).toBe('terminal');
    // A chat with no pick of its own moves nothing: the pop-up opens as any does.
    adoptChatView(popUpViewKey({ sessionId: 'fresh' }, true));
    expect(Object.keys(JSON.parse(storage.get(KEY)!))).toEqual(['chat', huddle]);
  });

  it("flips every agent pane in a huddle's pop-up with its one switch, and no shell", async () => {
    const { bodyViewKey, chosenView, paneShows, popUpViewKey, setChosenView } = await import('./session-view');
    const huddle = popUpViewKey({ sessionId: 'chat' }, true);
    setChosenView('helper', 'terminal');
    setChosenView(huddle, 'chat');
    // The chat's body and a helper's both read the pop-up's key, not their own sessions'.
    for (const shown of ['chat', 'helper']) expect(paneShows(chosenView(bodyViewKey(huddle, shown)), { own: true, agent: true })).toBe('chat');
    // A shell tab of either keeps its terminal.
    expect(paneShows(chosenView(bodyViewKey(huddle, 'helper')), { own: false, agent: true })).toBe('terminal');
    setChosenView(huddle, 'terminal');
    for (const shown of ['chat', 'helper']) expect(paneShows(chosenView(bodyViewKey(huddle, shown)), { own: true, agent: true })).toBe('terminal');
    // With no pop-up's key, a body reads its session's own, as a window does; a shell tile's body has no agent pane.
    expect(chosenView(bodyViewKey(undefined, 'helper'))).toBe('terminal');
    expect(paneShows('chat', { own: true, agent: false })).toBe('terminal');
  });

  it('says what each side of an agent\'s screen shows, for its strip to match a chat', async () => {
    const { sideShows } = await import('./session-view');
    const views = { own: 'terminal', picked: 'chat' } as const;
    expect(sideShows({ key: 'own', kind: 'own' }, views)).toBe('terminal');
    expect(sideShows({ key: 'own-view', kind: 'own-view', view: 'chat' }, views)).toBe('chat');
    expect(sideShows({ key: 'session:agent:fern', kind: 'agent' }, views)).toBe('chat');
    // A shell and a page have no view, whatever the switch says.
    for (const kind of ['tab', 'web']) expect(sideShows({ key: `${kind}:1`, kind }, views)).toBeUndefined();
  });

  it('keeps the choice for the run when storage cannot be written', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('full'); } });
    const { chosenView, setChosenView } = await import('./session-view');
    setChosenView('a', 'chat');
    expect(chosenView('a')).toBe('chat');
  });
});
