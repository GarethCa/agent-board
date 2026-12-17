import { describe, expect, it } from 'vitest';
import { STICK_DISTANCE } from './chat-follow';
import { ChatPlace, heldStill, onceDrawn, outOfSight } from './chat-place';

/** A chat's scroller, which clamps where it is scrolled to as a browser does, 400 tall, and rows in it. */
class Log {
  clientHeight = 400;
  offsetWidth = 600;
  /** How large the board draws it. */
  zoom = 1;
  scrollHeight: number;
  #top = 0;
  constructor(scrollHeight: number) {
    this.scrollHeight = scrollHeight;
  }
  get offsetHeight() {
    return this.clientHeight;
  }
  getBoundingClientRect() {
    return { height: this.offsetHeight * this.zoom };
  }
  get scrollTop() {
    return Math.min(this.#top, this.scrollHeight - this.clientHeight);
  }
  set scrollTop(top: number) {
    this.#top = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
  }
  /** A row `offset` down what the log holds. */
  row(offset: number) {
    const row = { offset, isConnected: true, getBoundingClientRect: () => ({ top: (row.offset - this.scrollTop) * this.zoom }) };
    return row;
  }
  get toEnd() {
    return this.scrollHeight - this.clientHeight - this.scrollTop;
  }
}

/** A chat of 1000 scrolled to its end, following it. */
function atEnd() {
  const log = new Log(1000);
  const place = new ChatPlace();
  place.gained(log);
  place.scrolled(log);
  expect(log.toEnd).toBe(0);
  return { log, place };
}

const where = (row: ReturnType<Log['row']>) => row.getBoundingClientRect().top;

describe('ChatPlace', () => {
  it('keeps the pressed line where it was when what it opens grows below it', () => {
    const { log, place } = atEnd();
    const line = log.row(900);
    const before = where(line);
    const settle = place.pressed(log, line);
    log.scrollHeight += 500;
    settle();
    place.resized(log);
    expect(where(line)).toBe(before);
  });

  it('keeps it there though the chat went to its new end before the press settled', () => {
    const { log, place } = atEnd();
    const line = log.row(900);
    const before = where(line);
    const settle = place.pressed(log, line);
    log.scrollHeight += 500;
    place.resized(log);
    expect(log.toEnd).toBe(0);
    settle();
    expect(where(line)).toBe(before);
  });

  it('keeps the pressed button where it was when what it closes is above it', () => {
    const { log, place } = atEnd();
    const less = log.row(950);
    const before = where(less);
    const settle = place.pressed(log, less);
    log.scrollHeight -= 300;
    less.offset -= 300;
    settle();
    expect(where(less)).toBe(before);
    expect(log.toEnd).toBe(0);
  });

  it('stays with a long opening at the end as new messages arrive', () => {
    const { log, place } = atEnd();
    const settle = place.pressed(log, log.row(900));
    log.scrollHeight += 500;
    settle();
    place.scrolled(log);
    for (let chunk = 0; chunk < 3; chunk++) {
      log.scrollHeight += 100;
      place.gained(log);
      place.resized(log);
    }
    expect(log.scrollTop).toBe(600);
  });

  it('leaves a reader who scrolled on through what they opened where they are', () => {
    const { log, place } = atEnd();
    const settle = place.pressed(log, log.row(900));
    log.scrollHeight += 500;
    settle();
    place.scrolled(log);
    log.scrollTop += 100;
    place.scrolled(log);
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.scrollTop).toBe(700);
  });

  it('keeps a reader further up where they are after they open something', () => {
    const { log, place } = atEnd();
    log.scrollTop = 200;
    place.scrolled(log);
    const settle = place.pressed(log, log.row(300));
    log.scrollHeight += 500;
    settle();
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.scrollTop).toBe(200);
  });

  it('stays put for a small opening near the end, until a new message takes it to the end again', () => {
    const { log, place } = atEnd();
    const settle = place.pressed(log, log.row(950));
    log.scrollHeight += STICK_DISTANCE - 10;
    settle();
    place.resized(log);
    // The event of a scroll the chat made itself, not the reader's.
    place.scrolled(log);
    place.resized(log);
    expect(log.scrollTop).toBe(600);
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.toEnd).toBe(0);
  });

  it('stays with an opening whose contents load later and push the end out of reach, until it is closed', () => {
    const { log, place } = atEnd();
    const line = log.row(950);
    let settle = place.pressed(log, line);
    log.scrollHeight += 20;
    settle();
    log.scrollHeight += 400;
    place.resized(log);
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.scrollTop).toBe(600);
    settle = place.pressed(log, line, false);
    log.scrollHeight -= 500;
    settle();
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.toEnd).toBe(0);
  });

  it('still goes to the end for a new message after a small opening and a taller message box', () => {
    const { log, place } = atEnd();
    const settle = place.pressed(log, log.row(950));
    log.scrollHeight += 20;
    settle();
    log.clientHeight -= 100;
    place.resized(log);
    place.gained(log);
    expect(log.toEnd).toBe(0);
  });

  it('still goes to the end for a new message after a small opening and a narrower window', () => {
    const { log, place } = atEnd();
    const settle = place.pressed(log, log.row(950));
    log.scrollHeight += 20;
    settle();
    log.offsetWidth -= 200;
    log.scrollHeight += 300;
    place.resized(log);
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.toEnd).toBe(0);
  });

  it('keeps the line where it was when what it opens loads later, in a chat with room to spare', () => {
    const log = new Log(400);
    const place = new ChatPlace();
    place.gained(log);
    const line = log.row(200);
    place.pressed(log, line)();
    log.scrollHeight += 800;
    place.resized(log);
    expect(where(line)).toBe(200);
    // The message box takes a second line.
    log.clientHeight -= 20;
    place.resized(log);
    expect(where(line)).toBe(200);
  });

  it('goes to the end as the chat shrinks after an opening that left the end in sight', () => {
    const { log, place } = atEnd();
    place.pressed(log, log.row(950))();
    log.clientHeight -= 100;
    place.resized(log);
    expect(log.toEnd).toBe(0);
  });

  it('follows at once after a closing that left the end in sight', () => {
    const { log, place } = atEnd();
    place.pressed(log, log.row(950), false)();
    log.scrollHeight += 100;
    place.resized(log);
    expect(log.toEnd).toBe(0);
  });

  it.each([0.5, 2])('keeps the pressed button where it was on a board zoomed to %s', (zoom) => {
    const { log, place } = atEnd();
    log.zoom = zoom;
    const less = log.row(900);
    const before = where(less);
    const settle = place.pressed(log, less, false);
    log.scrollHeight -= 300;
    less.offset -= 300;
    settle();
    expect(where(less)).toBe(before);
  });

  it('follows again once what was opened is closed', () => {
    const { log, place } = atEnd();
    const line = log.row(900);
    let settle = place.pressed(log, line);
    log.scrollHeight += 500;
    settle();
    settle = place.pressed(log, line, false);
    log.scrollHeight -= 500;
    settle();
    log.scrollHeight += 100;
    place.gained(log);
    expect(log.toEnd).toBe(0);
  });

  it('leaves a reader who scrolled up where they are', () => {
    const { log, place } = atEnd();
    log.scrollTop = 200;
    place.scrolled(log);
    log.scrollHeight += 100;
    place.gained(log);
    place.resized(log);
    expect(log.scrollTop).toBe(200);
  });

  it('follows again when the reader scrolls back to the end after opening something', () => {
    const { log, place } = atEnd();
    const settle = place.pressed(log, log.row(900));
    log.scrollHeight += 500;
    settle();
    log.scrollTop = 1100;
    place.scrolled(log);
    log.scrollHeight += 100;
    place.resized(log);
    expect(log.toEnd).toBe(0);
  });

  it('moves nothing when the pressed control goes with what it closed', () => {
    const { log, place } = atEnd();
    log.scrollTop = 300;
    place.scrolled(log);
    const close = log.row(400);
    const settle = place.pressed(log, close);
    close.isConnected = false;
    close.offset = 0;
    settle();
    expect(log.scrollTop).toBe(300);
  });

  it('stops following when it is left for a message further up', () => {
    const { log, place } = atEnd();
    place.leave();
    log.scrollTop = 100;
    place.resized(log);
    expect(log.scrollTop).toBe(100);
  });
});

describe('onceDrawn', () => {
  /** A page whose changes and frames come when the test says. */
  function page() {
    const watching = new Set<() => void>();
    const frames: (() => void)[] = [];
    class Changes {
      readonly #told: () => void;
      constructor(told: () => void) {
        this.#told = told;
      }
      observe() {
        watching.add(this.#told);
      }
      disconnect() {
        watching.delete(this.#told);
      }
    }
    return {
      watch: { Changes, frame: (run: () => void) => frames.push(run) },
      changes: () => [...watching].forEach((told) => told()),
      frame: () => frames.splice(0).forEach((run) => run()),
    };
  }
  const node = {} as Node;

  it('leaves a scroll made after the opening is drawn and before the next frame, however late that is', () => {
    const { log, place } = atEnd();
    const { watch, changes, frame } = page();
    const line = log.row(900);
    const before = where(line);
    onceDrawn(node, place.pressed(log, line), watch);
    log.scrollHeight += 500;
    changes();
    expect(where(line)).toBe(before);
    log.scrollTop += 300;
    frame();
    changes();
    expect(log.scrollTop).toBe(900);
  });

  it('puts nothing back for a press that drew nothing by the next frame', () => {
    const { log, place } = atEnd();
    const { watch, changes, frame } = page();
    onceDrawn(node, place.pressed(log, log.row(900)), watch);
    log.scrollTop = 100;
    frame();
    changes();
    expect(log.scrollTop).toBe(100);
  });
});

describe('outOfSight', () => {
  const log = { top: 100, bottom: 500 };

  it('is so for a part wholly above or below what shows, not one partly in it', () => {
    expect(outOfSight({ top: 0, bottom: 100 }, log)).toBe(true);
    expect(outOfSight({ top: 500, bottom: 700 }, log)).toBe(true);
    expect(outOfSight({ top: 0, bottom: 101 }, log)).toBe(false);
    expect(outOfSight({ top: 499, bottom: 900 }, log)).toBe(false);
  });
});

/** An element as far as `closest` and `matches` go: a tag, classes and attributes, inside another. */
class Part {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly parent: Part | undefined;
  previousElementSibling: Part | null = null;
  open = false;
  constructor(name: string, attributes: Record<string, string> = {}, parent?: Part) {
    this.name = name;
    this.attributes = attributes;
    this.parent = parent;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  get parentElement(): Part | null {
    return this.parent ?? null;
  }
  matches(selectors: string): boolean {
    return selectors.split(',').some((selector) => {
      const steps = selector.trim().split(/\s+/);
      const last = steps.pop()!;
      const within = (step: string) => this.parent !== undefined && this.parent.closest(step) !== null;
      return this.#is(last) && steps.every(within);
    });
  }
  closest(selectors: string): Part | null {
    return this.matches(selectors) ? this : (this.parent?.closest(selectors) ?? null);
  }
  /** Whether it fits a selector of one tag, classes and attributes. */
  #is(selector: string): boolean {
    const bits = selector.match(/^[a-z]+|\.[\w-]+|\[[^\]]+\]/g) ?? [];
    expect(bits.join(''), 'a selector this can read').toBe(selector);
    return bits.every((bit) => {
      if (bit.startsWith('.')) return (this.attributes['class'] ?? '').split(' ').includes(bit.slice(1));
      if (!bit.startsWith('[')) return this.name === bit;
      const [name, value] = bit.slice(1, -1).split('=');
      const has = this.attributes[name!];
      return has !== undefined && (value === undefined || value === `"${has}"`);
    });
  }
}

describe('heldStill', () => {
  const held = (target: Part) => heldStill(target as unknown as Element);
  const button = (name: string, expanded?: boolean) => new Part('button', { class: name, ...(expanded === undefined ? {} : { 'aria-expanded': String(expanded) }) });

  it('holds the text above Show all, and Show less itself', () => {
    const text = new Part('div', { class: 'chat-long' });
    const all = button('chat-more chat-user-more', false);
    all.previousElementSibling = text;
    expect(held(all)).toEqual({ still: text, opens: true });
    const less = button('chat-more chat-user-more', true);
    less.previousElementSibling = text;
    expect(held(less)).toEqual({ still: less, opens: false });
  });

  it.each(['chat-call-line', 'chat-fold'])('holds a %s, pressed anywhere on it, to open and to close', (name) => {
    for (const open of [false, true]) {
      const line = button(name, open);
      expect(held(new Part('span', {}, line))).toEqual({ still: line, opens: !open });
    }
  });

  it('holds the line of a pasted block', () => {
    const block = new Part('details', { class: 'chat-pasted' });
    const line = new Part('summary', {}, block);
    expect(held(line)).toEqual({ still: line, opens: true });
    block.open = true;
    expect(held(line)).toEqual({ still: line, opens: false });
  });

  it('holds the Close of a call opened beside a reply, and the Show of hidden messages', () => {
    const close = button('chat-opened-close');
    expect(held(close)).toEqual({ still: close, opens: false });
    const show = new Part('button', {}, new Part('div', { class: 'chat-agents-hidden' }));
    expect(held(show)).toEqual({ still: show, opens: true });
  });

  it('holds nothing for a press on what opens nothing', () => {
    expect(held(new Part('p', {}, new Part('div', { class: 'chat-view' })))).toBeUndefined();
    expect(held(button('chat-copy'))).toBeUndefined();
  });
});
