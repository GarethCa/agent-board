import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPlace } from './chat-place';
import { backTo, holdReading, keptReading, readingOf } from './chat-reading';

/** A chat 400 tall, `top` down the window, of rows one under the other: the times each carries and its height, 0 for one not drawn. */
function chat(rows: [at: string, height: number][], { zoom = 1, top = 50 } = {}) {
  let scrolled = 0;
  const measured = new Set<number>();
  const scrollHeight = rows.reduce((sum, [, height]) => sum + height, 0);
  const log = {
    /** The rows measured since it was last cleared. */
    measured,
    clientHeight: 400,
    offsetHeight: 400,
    offsetWidth: 600,
    scrollHeight,
    get scrollTop() {
      return scrolled;
    },
    set scrollTop(to: number) {
      scrolled = Math.max(0, Math.min(to, scrollHeight - 400));
    },
    getBoundingClientRect: () => ({ top, height: 400 * zoom }),
    querySelectorAll: () =>
      rows.map(([at, height], index) => ({
        getAttribute: () => at,
        getBoundingClientRect: () => {
          measured.add(index);
          const above = rows.slice(0, index).reduce((sum, [, tall]) => sum + tall, 0);
          return height === 0 ? { top: 0, height: 0 } : { top: top + (above - scrolled) * zoom, height: height * zoom };
        },
      })),
  };
  return log;
}

describe('the place of a reader', () => {
  it('is the same words in a chat of another width', () => {
    const wide = chat([['T1', 300], ['T2', 200], ['T3', 900]]);
    wide.scrollTop = 350;
    const narrow = chat([['T1', 700], ['T2', 400], ['T3', 1800]]);
    expect(backTo(narrow, readingOf(wide)!)).toBe(true);
    // A quarter into the second.
    expect(narrow.scrollTop).toBe(800);
  });

  it('tells apart rows written at the same time', () => {
    const wide = chat([['T1', 300], ['T1', 300], ['T1', 300], ['T1', 300]]);
    wide.scrollTop = 600;
    const narrow = chat([['T1', 500], ['T1', 500], ['T1', 500], ['T1', 500]]);
    backTo(narrow, readingOf(wide)!);
    expect(narrow.scrollTop).toBe(1000);
  });

  it('reads past a row that is not drawn', () => {
    const wide = chat([['T1', 300], ['T2', 0], ['T3', 900]]);
    wide.scrollTop = 150;
    expect(readingOf(wide)).toMatchObject({ at: 'T1', share: 0.5 });
  });

  it('is found by measuring no row above it', () => {
    const long = chat(Array.from({ length: 2000 }, (_, n) => [`T${n}`, 100]));
    long.scrollTop = 195_050;
    long.measured.clear();
    expect(readingOf(long)).toMatchObject({ at: 'T1950', share: 0.5 });
    expect(Math.min(...long.measured)).toBe(1950);
  });

  it('is the same at the zoom of a tile', () => {
    const tile = chat([['T1', 300], ['T2', 900]], { zoom: 0.5 });
    tile.scrollTop = 450;
    const window = chat([['T1', 300], ['T2', 900]]);
    backTo(window, readingOf(tile)!);
    expect(window.scrollTop).toBe(450);
  });

  it('falls back to the folded run that holds a call it was at', () => {
    const open = chat([['T1', 300], ['T2 T3', 40], ['T3', 600]]);
    open.scrollTop = 400;
    const shut = chat([['T1', 300], ['T2 T3', 40], ['T4', 900]]);
    expect(backTo(shut, readingOf(open)!)).toBe(true);
    expect(shut.scrollTop).toBe(300);
  });

  it('is nowhere in a chat without the row', () => {
    const wide = chat([['T1', 900]]);
    expect(backTo(chat([['T9', 900]]), readingOf(wide)!)).toBe(false);
    expect(readingOf(chat([]))).toBeUndefined();
  });
});

describe('a chat that takes the place of another', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const rows = (height: number): [string, number][] => ['T1', 'T2', 'T3', 'T4'].map((at) => [at, height]);
  /** A chat of the agent, drawn. */
  function drawn(height: number) {
    const place = new ChatPlace(keptReading('a'));
    const letGo = holdReading('a');
    const log = chat(rows(height));
    const scrollTo = (top: number) => {
      log.scrollTop = top;
      place.scrolled(log);
      place.note(log);
    };
    const show = () => {
      place.begins(log);
      place.gained(log);
      scrollTo(log.scrollTop);
    };
    return { log, place, letGo, scrollTo, show };
  }

  it('goes to what was being read, and stays there as the conversation grows', () => {
    const before = drawn(300);
    before.show();
    before.scrollTo(450);
    before.letGo();
    const after = drawn(600);
    vi.runAllTimers();
    after.show();
    expect(after.log.scrollTop).toBe(900);
    after.log.scrollHeight += 200;
    after.place.gained(after.log);
    expect(after.log.scrollTop).toBe(900);
    after.letGo();
    vi.runAllTimers();
  });

  it('follows the end when the reader was at it', () => {
    const before = drawn(300);
    before.show();
    before.scrollTo(450);
    before.scrollTo(800);
    before.letGo();
    const after = drawn(600);
    vi.runAllTimers();
    after.show();
    expect(after.log.scrollTop).toBe(2000);
    after.letGo();
    vi.runAllTimers();
  });

  it('keeps the place though what was just sent is drawn before the conversation', () => {
    const before = drawn(300);
    before.show();
    before.scrollTo(450);
    before.letGo();
    const after = drawn(600);
    after.place.gained(after.log);
    after.scrollTo(after.log.scrollTop);
    after.show();
    expect(after.log.scrollTop).toBe(900);
    after.letGo();
    vi.runAllTimers();
  });

  it('starts at the end once no chat of the agent has been drawn', () => {
    const before = drawn(300);
    before.show();
    before.scrollTo(450);
    before.letGo();
    vi.runAllTimers();
    const after = drawn(600);
    after.show();
    expect(after.log.scrollTop).toBe(2000);
    after.letGo();
    vi.runAllTimers();
  });
});
