import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import { enterAsks, opensBeside, pickedKey, rowHints, type SpotlightPlace } from './Spotlight';
import type { SpotlightRow, SpotlightSubject } from './spotlight-results';

const agent: SpotlightSubject = { kind: 'agent', agent: { sessionId: 'a' } as Agent };
const pr: SpotlightSubject = { kind: 'pr', pr: { repo: 'acme/app', number: 7 } } as SpotlightSubject;
const web: SpotlightSubject = { kind: 'web', url: 'https://example.com' };
const zone = { kind: 'zone', zone: { id: 'z' } } as SpotlightSubject;

const shell = { kind: 'shell', shell: { id: 'sh' } } as SpotlightSubject;
const setting: SpotlightSubject = { kind: 'setting', pane: 'board.tidying' };
const inWindow: SpotlightPlace<null> = { context: null, mode: 'switch' };
const inTile: SpotlightPlace<null> = { context: null, mode: 'open' };
// An agent selected on the board: a pull request has one to open beside.
const onBoard: SpotlightPlace<null> = { context: null, mode: 'show', opensBeside: () => true };

describe('whether ⌘↵ opens a row beside what is open', () => {
  it('does for a session, a pull request or a page, in a view', () => {
    for (const place of [inWindow, inTile]) expect([agent, shell, pr, web, zone].map((subject) => opensBeside({ subject }, place))).toEqual([true, true, true, true, false]);
  });

  it('does on the board for a pull request or a page, never for a session, which opens there', () => {
    expect([agent, shell, pr, web, zone].map((subject) => opensBeside({ subject }, onBoard))).toEqual([false, false, true, true, false]);
  });

  it('does only where the place has something to open it beside', () => {
    const asked: Surface[] = [];
    const place: SpotlightPlace<null> = {
      context: null,
      mode: 'switch',
      opensBeside: (surface) => {
        asked.push(surface);
        return surface.kind === 'pr';
      },
    };
    expect([agent, pr, web, zone].map((subject) => opensBeside({ subject }, place))).toEqual([false, true, false, false]);
    expect(asked[0]).toEqual({ kind: 'session', target: { kind: 'agent', id: 'a' } });
  });
});

describe('⌘↵ on a row of another board', () => {
  const away = { subject: agent, board: { id: 'other', name: 'Other', color: null } } as unknown as Parameters<typeof opensBeside>[0];
  const cmd = { metaKey: true, ctrlKey: false, shiftKey: false };

  it('opens nothing beside from a view, which the switch to that board leaves, and the hint says so', () => {
    for (const place of [inWindow, inTile]) {
      expect(enterAsks(away, place, cmd)).toBe('view');
      expect(rowHints(away, place).beside).toBe(false);
    }
  });

  it('opens its pull request beside the agent selected, from the board', () => {
    expect(opensBeside({ ...away, subject: pr }, onBoard)).toBe(true);
  });
});

describe('what ↵ on a row asks for, by the keys held', () => {
  const held = (keys: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey', boolean>> = {}) => ({ metaKey: false, ctrlKey: false, shiftKey: false, ...keys });
  const nothingBeside = (mode: SpotlightPlace<null>['mode']): SpotlightPlace<null> => ({ context: null, mode, opensBeside: () => false });

  it('on the board, ↵ goes to the tile of the agent or shell picked, and ⇧↵ opens its view, as ⌘↵ does', () => {
    for (const subject of [agent, shell]) {
      expect(enterAsks({ subject }, onBoard, held())).toBe('board');
      expect(enterAsks({ subject }, onBoard, held({ shiftKey: true }))).toBe('view');
      expect(enterAsks({ subject }, onBoard, held({ metaKey: true }))).toBe('view');
      expect(enterAsks({ subject }, onBoard, held({ ctrlKey: true }))).toBe('view');
    }
  });

  it('in a view, the other way round: ↵ shows the session there, and ⇧↵ goes to its tile on the board', () => {
    for (const place of [inWindow, inTile]) {
      for (const subject of [agent, shell]) {
        expect(enterAsks({ subject }, place, held())).toBe('view');
        expect(enterAsks({ subject }, place, held({ shiftKey: true }))).toBe('board');
      }
    }
  });

  it('in a view, ⌘↵ (Ctrl+↵) opens a session beside, or as ↵ does where nothing can be beside', () => {
    expect(enterAsks({ subject: agent }, inWindow, held({ metaKey: true }))).toBe('beside');
    expect(enterAsks({ subject: agent }, inWindow, held({ ctrlKey: true }))).toBe('beside');
    expect(enterAsks({ subject: agent }, inWindow, held({ metaKey: true, shiftKey: true }))).toBe('beside');
    expect(enterAsks({ subject: agent }, nothingBeside('switch'), held({ metaKey: true }))).toBe('view');
  });

  it('opens a pull request or a page with ↵ and ⇧↵ alike, and beside with ⌘↵, on the board and in a view', () => {
    for (const place of [onBoard, inWindow]) {
      for (const subject of [pr, web]) {
        expect(enterAsks({ subject }, place, held())).toBe('view');
        expect(enterAsks({ subject }, place, held({ shiftKey: true }))).toBe('view');
        expect(enterAsks({ subject }, place, held({ metaKey: true }))).toBe('beside');
      }
    }
    expect(enterAsks({ subject: pr }, nothingBeside('show'), held({ metaKey: true }))).toBe('view');
  });

  it('does one thing on a zone or a setting, whatever is held', () => {
    for (const place of [onBoard, inWindow]) {
      for (const subject of [zone, setting]) {
        for (const keys of [held(), held({ shiftKey: true }), held({ metaKey: true })]) expect(enterAsks({ subject }, place, keys)).toBe('view');
      }
    }
  });
});

describe('what the switcher says its keys do', () => {
  it('names both sides of a session, the one ↵ stays on first', () => {
    for (const subject of [agent, shell]) {
      expect(rowHints({ subject }, onBoard)).toEqual({ enter: 'show on board', shift: 'open', beside: false });
      expect(rowHints({ subject }, inWindow)).toEqual({ enter: 'switch', shift: 'show on board', beside: true });
      expect(rowHints({ subject }, inTile)).toEqual({ enter: 'open', shift: 'show on board', beside: true });
    }
  });

  it('says ⇧↵ of nothing else, and ⌘↵ of a pull request or a page that can open beside', () => {
    expect(rowHints({ subject: pr }, onBoard)).toEqual({ enter: 'open', beside: true });
    expect(rowHints({ subject: web }, inWindow)).toEqual({ enter: 'open', beside: true });
    expect(rowHints({ subject: pr }, { ...onBoard, opensBeside: () => false })).toEqual({ enter: 'open', beside: false });
    expect(rowHints({ subject: setting }, inWindow)).toEqual({ enter: 'open', beside: false });
  });

  it('says a zone shows on the board, from a view too', () => {
    for (const place of [onBoard, inWindow, inTile]) expect(rowHints({ subject: zone }, place)).toEqual({ enter: 'show on board', beside: false });
  });
});

describe('what a pick counts under, for picks to rise among matches as good', () => {
  const row = (key: string, subject: SpotlightSubject): SpotlightRow => ({ key, subject, name: 'Docs', sub: '', marks: [] });

  it('counts a session under its row in the list, picked from that row or from its window\'s', () => {
    expect(pickedKey(row('agent:a', agent), undefined)).toBe('agent:a');
    expect(pickedKey(row('window:a', agent), undefined)).toBe('agent:a');
    expect(pickedKey(row('window:sh', { kind: 'shell', shell: { id: 'sh' } } as SpotlightSubject), undefined)).toBe('shell:sh');
    expect(pickedKey(row('setting:tidying', { kind: 'setting', pane: 'board.tidying' }), undefined)).toBe('setting:tidying');
  });

  it('counts nothing for the view already shown, which picking only closes', () => {
    expect(pickedKey(row('window:a', agent), 'agent:a')).toBeUndefined();
    expect(pickedKey(row('agent:a', agent), 'agent:a')).toBeUndefined();
  });
});
