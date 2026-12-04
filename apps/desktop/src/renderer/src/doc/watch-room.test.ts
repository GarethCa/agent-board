import { describe, expect, it } from 'vitest';
import { watchRoom } from './watch-room';

/** A ResizeObserver stand-in: what it watches, and a way to report sizes to its callback. */
function fakeObserver() {
  const watched: Element[] = [];
  let report: ResizeObserverCallback = () => {};
  let stopped = false;
  const make = (callback: ResizeObserverCallback) => {
    report = callback;
    return { observe: (target: Element) => void watched.push(target), disconnect: () => void (stopped = true) };
  };
  const resize = (...sizes: [Element, number][]) =>
    report(sizes.map(([target, width]) => ({ target, contentRect: { width } }) as unknown as ResizeObserverEntry), {} as ResizeObserver);
  return { make, watched, resize, stopped: () => stopped };
}

const part = (name: string) => ({ name }) as unknown as Element;

describe('watching a reading view’s room', () => {
  const view = part('view');
  const scroller = part('scroller');
  const column = part('column');

  it('watches the view, the scroller and the column, so the rail or the font moving the column re-checks it', () => {
    const fake = fakeObserver();
    watchRoom({ view, scroller, column }, () => {}, () => {}, fake.make);
    expect(fake.watched).toEqual([view, scroller, column]);
  });

  it('hears every change, but takes the width only from the view', () => {
    const fake = fakeObserver();
    const widths: number[] = [];
    let changes = 0;
    watchRoom({ view, scroller, column }, (width) => widths.push(width), () => changes++, fake.make);
    fake.resize([scroller, 684]);
    fake.resize([view, 915], [column, 700]);
    expect(widths).toEqual([915]);
    expect(changes).toBe(2);
  });

  it('skips a part not yet there, and stops watching when stopped', () => {
    const fake = fakeObserver();
    const stop = watchRoom({ view, scroller: null, column: null }, () => {}, () => {}, fake.make);
    expect(fake.watched).toEqual([view]);
    stop();
    expect(fake.stopped()).toBe(true);
  });
});
