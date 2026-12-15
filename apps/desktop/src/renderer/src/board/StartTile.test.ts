import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { TooltipProvider } from '../ui';
import { agentStartLines, spareOverflows, StartTile, stepLine, watchWholeLines, wholeLinesIn } from './StartTile';
import { START } from './TileGallery';

const agent = (fields: Partial<Agent>) =>
  ({ harness: 'claude', branch: 'pick-a-cache', worktree: '/worktrees/pick-a-cache', ownsWorktree: true, exitCode: null, startup: null, ...fields }) as Agent;

describe('a starting tile', () => {
  it('reads each step as it goes, then as what it made', () => {
    expect(stepLine({ kind: 'issue', state: 'now', detail: null }, 'claude')).toEqual({ state: 'now', text: 'reading the issue…' });
    expect(stepLine({ kind: 'issue', state: 'done', detail: '#34' }, 'claude')).toEqual({ state: 'done', text: 'issue #34' });
    expect(stepLine({ kind: 'worktree', state: 'now', detail: null }, 'claude').text).toBe('creating worktree…');
    expect(stepLine({ kind: 'worktree', state: 'done', detail: 'pick-a-cache' }, 'claude').text).toBe('worktree pick-a-cache');
    expect(stepLine({ kind: 'worktree', state: 'failed', detail: null }, 'claude').text).toBe('creating worktree');
    expect(stepLine({ kind: 'launch', state: 'now', detail: null }, 'codex').text).toBe('starting Codex…');
    expect(stepLine({ kind: 'launch', state: 'failed', detail: null }, 'claude').text).toBe("couldn't start Claude");
  });

  it("lists a started agent's worktree, then its harness starting or how it exited before it came up", () => {
    expect(agentStartLines(agent({ startup: { output: null, failed: false } }))).toEqual([
      { state: 'done', text: 'worktree pick-a-cache' },
      { state: 'now', text: 'starting Claude…' },
    ]);
    expect(agentStartLines(agent({ exitCode: 1, startup: { output: 'ANTHROPIC_API_KEY not set', failed: true } }))).toEqual([
      { state: 'done', text: 'worktree pick-a-cache' },
      { state: 'failed', text: 'claude exited (code 1)' },
    ]);
    // A reviewer's detached checkout has no branch of its own: its folder names it; a folder it was put in, nothing.
    expect(agentStartLines(agent({ branch: '', startup: { output: null, failed: false } }))[0]!.text).toBe('worktree pick-a-cache');
    expect(agentStartLines(agent({ ownsWorktree: false, startup: { output: null, failed: false } }))).toEqual([{ state: 'now', text: 'starting Claude…' }]);
  });
});

describe("a huddle's start tile", () => {
  const drawn = (huddleChat: boolean) =>
    renderToStaticMarkup(createElement(TooltipProvider, null, createElement(StartTile, { id: `start:${START.sessionId}`, start: { ...START, huddleChat } })));
  it('is its huddle’s tile from the moment it is asked for, before its agent is made; any other start is a plain one', () => {
    expect(drawn(true)).toContain('data-huddle=""');
    expect(drawn(false)).not.toContain('data-huddle');
  });
});

describe("a start's spare steps", () => {
  const footer = (top: number, bottom: number) => ({ top, bottom });
  it('go when the footer ends past the tile, wherever the tile is on the page', () => {
    expect(spareOverflows({ footer: footer(90, 120), inside: 100, above: 86 })).toBe(true);
    expect(spareOverflows({ footer: footer(-330, -300), inside: -320, above: -334 })).toBe(true);
    expect(spareOverflows({ footer: footer(70, 100.4), inside: 100, above: 66 })).toBe(false);
    expect(spareOverflows({ footer: footer(1570, 1600), inside: 1607, above: 1566 })).toBe(false);
  });
  it("go when an agent's tile keeps its footer inside but the error under them runs down over its buttons", () => {
    // A failed agent's tile in the gallery: the footer sits at the tile's foot, the error's second line under Retry.
    expect(spareOverflows({ footer: footer(197, 223), inside: 225, above: 209 })).toBe(true);
    // The same tile once the done step is gone: the error ends above the buttons.
    expect(spareOverflows({ footer: footer(197, 223), inside: 225, above: 193 })).toBe(false);
  });
  it('stay when the tile has no footer, above the page or below it', () => {
    expect(spareOverflows({ footer: undefined, inside: -322, above: -300 })).toBe(false);
    expect(spareOverflows({ footer: undefined, inside: 1607, above: 1700 })).toBe(false);
  });
});

describe("a failed start's error", () => {
  // Its line: 12px at a leading of 1.35, 16.2px.
  it('shows the whole lines its box holds, never part of one', () => {
    // A tile short of room squeezes it to a line and a half: one line shows, clamped, and none is cut through.
    expect(wholeLinesIn(24, 16.2)).toBe(1);
  });

  it('keeps a line its box rounds down by a pixel, and one line at least', () => {
    // clientHeight is whole pixels: two lines, 32.4px, read as 32.
    expect(wholeLinesIn(32, 16.2)).toBe(2);
    expect(wholeLinesIn(3, 16.2)).toBe(1);
  });
});

describe("watching a failed start's error", () => {
  /** An error in a tile: its height is what its box gives it, capped by the max-height the watch sets. */
  function errorIn(room: { height: number }) {
    const props = new Map<string, string>();
    const style = {
      removeProperty: (name: string) => void props.delete(name),
      setProperty: (name: string, value: string) => void props.set(name, value),
      set maxHeight(value: string) {
        props.set('max-height', value);
      },
    };
    const tile = { name: 'tile' } as unknown as HTMLElement;
    const steps = { name: 'steps' } as unknown as Element;
    const box = { name: 'said', children: [steps] } as unknown as HTMLElement;
    const element = {
      style,
      parentElement: box,
      closest: () => tile,
      get clientHeight() {
        const cap = props.get('max-height');
        return Math.round(Math.min(room.height, cap === undefined ? Infinity : parseFloat(cap)));
      },
    };
    (box.children as unknown as Element[]).push(element as unknown as Element);
    return { element: element as unknown as HTMLElement, props, tile, box, steps };
  }

  function fakeObserver() {
    const watched: Element[] = [];
    let fit = () => {};
    const make = (callback: () => void) => {
      fit = callback;
      return { observe: (target: Element) => void watched.push(target), disconnect: () => {} };
    };
    // It reports a resize only for what it watches.
    return { make, watched, resize: (target: Element) => watched.includes(target) && fit() };
  }

  it('watches the tile, its own box and the rows beside it', () => {
    const { element, tile, box, steps } = errorIn({ height: 24 });
    const fake = fakeObserver();
    watchWholeLines(element, () => 16.2, fake.make);
    expect(fake.watched).toEqual([tile, box, steps, element]);
  });

  it('grows back to two lines when its box gets the room, the tile the same size', () => {
    const room = { height: 24 };
    const { element, props, box } = errorIn(room);
    const fake = fakeObserver();
    watchWholeLines(element, () => 16.2, fake.make);
    expect(props.get('-webkit-line-clamp')).toBe('1');
    // The name above it wraps to one line: its box grows, and reports it.
    room.height = 32.4;
    fake.resize(box);
    expect(props.get('-webkit-line-clamp')).toBe('2');
    expect(props.get('max-height')).toBe('32.4px');
  });
});
