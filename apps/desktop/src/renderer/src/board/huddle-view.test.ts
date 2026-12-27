import { describe, expect, it } from 'vitest';
import type { PullRequest } from '@agent-board/daemon/protocol';
import {
  liveWhileOpen,
  opensAsBoard,
  restingOver,
  restsInTerminal,
  shownHuddleViews,
  huddlesLeavingTerminal,
  HUDDLE_TERMINAL_SIZE,
  huddleOver,
  huddlesOpenAsFrom,
  huddleViewOf,
  huddleViewsFrom,
  withHuddleTerminals,
  withHuddleView,
} from './huddle-view';
import { keepPresent } from './tile-size';

describe('the Huddles open as setting', () => {
  it('is Card, as an agent’s tile rests, unless Terminal or Board was saved', () => {
    expect(huddlesOpenAsFrom(undefined)).toBe('card');
    expect(huddlesOpenAsFrom('nonsense')).toBe('card');
    expect(huddlesOpenAsFrom('card')).toBe('card');
    expect(huddlesOpenAsFrom('board')).toBe('board');
    expect(huddlesOpenAsFrom('terminal')).toBe('terminal');
  });
});

describe('whether a huddle opens as its board', () => {
  it('follows the view its tile shows, else the setting, by its chat’s session id', () => {
    expect(opensAsBoard('a', {}, 'board')).toBe(true);
    expect(opensAsBoard('a', {}, 'terminal')).toBe(false);
    expect(opensAsBoard('a', { 'agent:a': 'board' }, 'card')).toBe(true);
    expect(opensAsBoard('a', { 'agent:a': 'terminal' }, 'board')).toBe(false);
  });

  it('is false for an over huddle, which the shown views rest as its card, whatever the default', () => {
    const shown = shownHuddleViews({}, new Set(['agent:a']));
    expect(opensAsBoard('a', shown, 'board')).toBe(false);
  });
});

describe('a huddle’s own view', () => {
  it('can be the board: it rests as its card, and a double-click takes the user into its board', () => {
    expect(huddleViewOf({}, 'agent:a', 'board')).toBe('board');
    expect(huddleViewOf({ 'agent:a': 'board' }, 'agent:a', 'terminal')).toBe('board');
    expect(restsInTerminal(['agent:a'], new Set(), {}, 'board', 'agent:a')).toBe(false);
  });

  it('is the default until the tile is switched by hand, and the default changes no tile switched', () => {
    const views = withHuddleView({}, 'agent:a', 'card');
    expect(huddleViewOf(views, 'agent:a', 'terminal')).toBe('card');
    expect(huddleViewOf(views, 'agent:b', 'terminal')).toBe('terminal');
    expect(huddleViewOf(views, 'agent:b', 'card')).toBe('card');
    expect(huddleViewOf(views, 'agent:a', 'card')).toBe('card');
  });

  it('keeps the same object when nothing changes', () => {
    const views = withHuddleView({}, 'agent:a', 'card');
    expect(withHuddleView(views, 'agent:a', 'card')).toBe(views);
    expect(withHuddleView(views, 'agent:a', 'terminal')).toEqual({ 'agent:a': 'terminal' });
  });

  it('is read back from the view state, dropping what is not a view', () => {
    expect(huddleViewsFrom({ 'agent:a': 'card', 'agent:b': 'terminal', 'agent:c': 'board', 'agent:d': 3, 'agent:e': 'nonsense' })).toEqual({
      'agent:a': 'card',
      'agent:b': 'terminal',
      'agent:c': 'board',
    });
    expect(huddleViewsFrom(null)).toEqual({});
    expect(huddleViewsFrom(['card'])).toEqual({});
  });

  it('is forgotten once its tile goes', () => {
    const views = { 'agent:a': 'card', 'agent:b': 'terminal' } as const;
    expect(keepPresent(views, new Set(['agent:a', 'agent:b']))).toBe(views);
    expect(keepPresent(views, new Set(['agent:b']))).toEqual({ 'agent:b': 'terminal' });
  });
});

describe('huddles in the terminal view', () => {
  it('are expanded in place, at their last size or the terminal size', () => {
    const expanded = [{ id: 'agent:x', width: 900, height: 500 }];
    const next = withHuddleTerminals(expanded, ['agent:a', 'agent:b'], new Set(), { 'agent:b': { width: 800, height: 400 } });
    expect(next).toEqual([...expanded, { id: 'agent:a', ...HUDDLE_TERMINAL_SIZE }, { id: 'agent:b', width: 800, height: 400 }]);
  });

  it('leave an expanded one where it is, and the array the same when all are open', () => {
    const expanded = [{ id: 'agent:a', width: 900, height: 500 }];
    expect(withHuddleTerminals(expanded, ['agent:a'], new Set(), {})).toBe(expanded);
  });

  it('go back to their card when the default turns to Card, all but those switched by hand', () => {
    const views = { 'agent:b': 'terminal' } as const;
    const none = new Set<string>();
    expect(huddlesLeavingTerminal(['agent:a', 'agent:b'], none, views, 'terminal', 'card')).toEqual(['agent:a']);
    expect(huddlesLeavingTerminal(['agent:a', 'agent:b'], none, views, 'card', 'terminal')).toEqual([]);
    expect(huddlesLeavingTerminal(['agent:a'], none, {}, 'card', 'card')).toEqual([]);
    expect(huddlesLeavingTerminal(['agent:a'], new Set(['agent:a']), {}, 'terminal', 'card')).toEqual([]);
    // Board rests as the card on the board above it, so it takes them out of the terminal too.
    expect(huddlesLeavingTerminal(['agent:a', 'agent:b'], none, views, 'terminal', 'board')).toEqual(['agent:a']);
    expect(huddlesLeavingTerminal(['agent:a'], none, {}, 'board', 'card')).toEqual([]);
  });

  it('are not expanded while their session window has them', () => {
    expect(withHuddleTerminals([], ['agent:a'], new Set(['agent:a']), {})).toEqual([]);
  });

  it('rest open: only a huddle in the terminal view, by default or by hand, is left open by a collapse the board makes', () => {
    const huddles = ['agent:a', 'agent:b'];
    const none = new Set<string>();
    const views = { 'agent:b': 'card' } as const;
    expect(restsInTerminal(huddles, none, views, 'terminal', 'agent:a')).toBe(true);
    expect(restsInTerminal(huddles, none, views, 'terminal', 'agent:b')).toBe(false);
    expect(restsInTerminal(huddles, none, { 'agent:a': 'terminal' }, 'card', 'agent:a')).toBe(true);
    expect(restsInTerminal(huddles, none, {}, 'card', 'agent:a')).toBe(false);
    expect(restsInTerminal(huddles, none, {}, 'terminal', 'agent:other')).toBe(false);
    expect(restsInTerminal(huddles, new Set(['agent:a']), {}, 'terminal', 'agent:a')).toBe(false);
  });
});

describe('a huddle that is over', () => {
  const live: Parameters<typeof huddleOver>[0] = { endedAt: null, state: 'idle', workFinishedAt: null, pullRequests: [] };
  const pr = (state: 'open' | 'merged'): PullRequest => ({ number: 7, title: 'Watch settings', url: '', state, checks: 'passing' });

  it('is one whose chat ended, is done, or whose pull request merged; its own or a helper’s', () => {
    expect(huddleOver(live, [])).toBe(false);
    expect(huddleOver({ ...live, endedAt: '2026-11-14T10:00:00Z' }, [])).toBe(true);
    expect(huddleOver({ ...live, state: 'done' }, [])).toBe(true);
    expect(huddleOver({ ...live, workFinishedAt: '2026-11-14T10:00:00Z' }, [])).toBe(true);
    expect(huddleOver({ ...live, pullRequests: [pr('merged')] }, [])).toBe(true);
    expect(huddleOver(live, [{ pullRequests: [pr('merged')] }])).toBe(true);
    expect(huddleOver(live, [{ pullRequests: [pr('open')] }])).toBe(false);
  });

  it('rests as its card whatever the default, unless switched by hand to its terminal', () => {
    expect(huddleViewOf({}, 'agent:a', 'terminal', true)).toBe('card');
    expect(huddleViewOf({ 'agent:a': 'terminal' }, 'agent:a', 'terminal', true)).toBe('terminal');
    expect(huddleViewOf({}, 'agent:a', 'terminal', false)).toBe('terminal');
  });
});

describe('a huddle going over while its tile is open', () => {
  const none: ReadonlySet<string> = new Set();
  const over = new Set(['agent:a']);

  it('keeps the tile in its view until it is closed, then rests as its card', () => {
    // Opened while live: held through the huddle going over.
    const opened = liveWhileOpen(none, ['agent:a'], none);
    const held = liveWhileOpen(opened, ['agent:a'], over);
    expect(held).toBe(opened);
    const resting = restingOver(over, held);
    expect(resting.has('agent:a')).toBe(false);
    expect(shownHuddleViews({}, resting)).toEqual({});
    expect(restsInTerminal(['agent:a'], resting, {}, 'terminal', 'agent:a')).toBe(true);
    // Closed, it is let go, and rests as its card.
    const closed = liveWhileOpen(held, [], over);
    expect(closed.size).toBe(0);
    expect(shownHuddleViews({}, restingOver(over, closed))).toEqual({ 'agent:a': 'card' });
    expect(restsInTerminal(['agent:a'], restingOver(over, closed), {}, 'terminal', 'agent:a')).toBe(false);
  });

  it('does not hold a tile opened after its huddle was over: it opens as its card', () => {
    const held = liveWhileOpen(none, ['agent:a'], over);
    expect(held.size).toBe(0);
    expect(shownHuddleViews({}, restingOver(over, held))).toEqual({ 'agent:a': 'card' });
  });

  it('leaves a tile switched by hand in the view it was switched to', () => {
    expect(shownHuddleViews({ 'agent:a': 'terminal' }, over)).toEqual({ 'agent:a': 'terminal' });
  });

  it('keeps the same objects when nothing changes', () => {
    const views = { 'agent:b': 'card' as const };
    expect(shownHuddleViews(views, none)).toBe(views);
    expect(restingOver(over, none)).toBe(over);
    const held = liveWhileOpen(none, ['agent:b'], none);
    expect(liveWhileOpen(held, ['agent:b'], over)).toBe(held);
  });
});
