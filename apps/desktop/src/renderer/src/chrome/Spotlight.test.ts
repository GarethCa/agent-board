import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import { enterAsks, enterOpensTile, opensBeside, pickedKey, type SpotlightPlace } from './Spotlight';
import type { SpotlightRow, SpotlightSubject } from './spotlight-results';

const agent: SpotlightSubject = { kind: 'agent', agent: { sessionId: 'a' } as Agent };
const pr: SpotlightSubject = { kind: 'pr', pr: { repo: 'acme/app', number: 7 } } as SpotlightSubject;
const web: SpotlightSubject = { kind: 'web', url: 'https://example.com' };
const zone = { kind: 'zone', zone: { id: 'z' } } as SpotlightSubject;

describe('whether ⇧↵ opens a row beside what is open', () => {
  const inWindow: SpotlightPlace<null> = { context: null, mode: 'switch' };

  it('does for a session, a pull request or a page, in a window', () => {
    expect([agent, pr, web].map((subject) => opensBeside(subject, inWindow))).toEqual([true, true, true]);
    expect(opensBeside(zone, inWindow)).toBe(false);
  });

  it('does only where the place has something to open it beside, as the board with nothing selected has not', () => {
    const asked: Surface[] = [];
    const onBoard: SpotlightPlace<null> = {
      context: null,
      mode: 'show',
      opensBeside: (surface) => {
        asked.push(surface);
        return surface.kind === 'pr';
      },
    };
    expect([agent, pr, web].map((subject) => opensBeside(subject, onBoard))).toEqual([false, true, false]);
    expect(asked[0]).toEqual({ kind: 'session', target: { kind: 'agent', id: 'a' } });
    expect(opensBeside(zone, onBoard)).toBe(false);
  });
});

describe('what ↵ on a row asks for, by the keys held', () => {
  const held = (keys: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey', boolean>> = {}) => ({ metaKey: false, ctrlKey: false, shiftKey: false, ...keys });
  const shell = { kind: 'shell', shell: { id: 'sh' } } as SpotlightSubject;
  const setting: SpotlightSubject = { kind: 'setting', pane: 'board.tidying' };
  // An agent selected on the board: a pull request has one to open beside.
  const onBoard: SpotlightPlace<null> = { context: null, mode: 'show', enterOpens: true, opensBeside: () => true };
  const inView: SpotlightPlace<null> = { context: null, mode: 'switch' };
  const plain = { open: false, beside: false };
  const opens = { open: true, beside: false };

  it('on the board, ↵ opens the agent or shell picked, as ⌘↵ does, and ⇧↵ only shows its tile', () => {
    for (const subject of [agent, shell]) {
      expect(enterAsks(subject, onBoard, held())).toEqual(opens);
      expect(enterAsks(subject, onBoard, held({ metaKey: true }))).toEqual(opens);
      expect(enterAsks(subject, onBoard, held({ ctrlKey: true }))).toEqual(opens);
      expect(enterAsks(subject, onBoard, held({ shiftKey: true }))).toEqual(plain);
      // ⌘ says open, whatever is held with it.
      expect(enterAsks(subject, onBoard, held({ metaKey: true, shiftKey: true }))).toEqual(opens);
    }
  });

  it('on the board, ↵ and ⇧↵ do one thing on a zone or a setting', () => {
    for (const subject of [zone, setting]) {
      expect(enterAsks(subject, onBoard, held())).toEqual(plain);
      expect(enterAsks(subject, onBoard, held({ shiftKey: true }))).toEqual(plain);
      expect(enterAsks(subject, onBoard, held({ metaKey: true }))).toEqual(opens);
    }
  });

  it('on the board, a tile row says ↵ opens it; a pull request, a page, a zone, a setting, or a row in a view does not', () => {
    expect([agent, shell, pr, web, zone, setting].map((subject) => enterOpensTile(subject, onBoard))).toEqual([true, true, false, false, false, false]);
    expect(enterOpensTile(agent, inView)).toBe(false);
    expect(enterOpensTile(agent, undefined)).toBe(false);
  });

  it('on the board, ⇧↵ still opens a pull request or a page beside the agent selected', () => {
    expect(enterAsks(pr, onBoard, held({ shiftKey: true }))).toEqual({ open: false, beside: true });
    expect(enterAsks(web, onBoard, held({ shiftKey: true }))).toEqual({ open: false, beside: true });
  });

  it('in a view an agent is open in, ↵ switches the view to the row, ⇧↵ opens a session beside, and ⌘↵ opens', () => {
    for (const subject of [agent, shell]) {
      expect(enterAsks(subject, inView, held())).toEqual(plain);
      expect(enterAsks(subject, inView, held({ shiftKey: true }))).toEqual({ open: false, beside: true });
      expect(enterAsks(subject, inView, held({ metaKey: true }))).toEqual(opens);
    }
    for (const subject of [zone, setting]) {
      expect(enterAsks(subject, inView, held())).toEqual(plain);
      expect(enterAsks(subject, inView, held({ shiftKey: true }))).toEqual(plain);
      expect(enterAsks(subject, inView, held({ metaKey: true }))).toEqual(opens);
    }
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
