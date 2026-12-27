import { describe, expect, it } from 'vitest';
import { foldTo, foldedBounds, pictureScale, heightPulled, keptFrame, scrollToShow } from './card-size';

const sizes = { folded: { width: 128, height: 132 }, open: { width: 340, height: 220 } };

describe('foldTo', () => {
  it('folds to the icon, keeping the size the card had open', () => {
    expect(foldTo({ width: 480, height: 600, data: {} }, true, sizes)).toEqual({ size: sizes.folded, kept: { openSize: { width: 480, height: 600 } } });
  });

  it('folds to the icon size it kept, as the user last sized it folded', () => {
    expect(foldTo({ width: 480, height: 600, data: { foldedSize: { width: 256, height: 264 } } }, true, sizes)).toEqual({
      size: { width: 256, height: 264 },
      kept: { openSize: { width: 480, height: 600 } },
    });
    expect(foldTo({ width: 480, height: 600, data: { foldedSize: { height: 9 } } }, true, sizes).size).toEqual(sizes.folded);
  });

  it('unfolds to the size it kept, or the card’s own for one that kept none, keeping its icon’s size', () => {
    const icon = { foldedSize: { width: 128, height: 132 } };
    expect(foldTo({ width: 128, height: 132, data: { openSize: { width: 480, height: 600 } } }, false, sizes)).toEqual({ size: { width: 480, height: 600 }, kept: icon });
    expect(foldTo({ width: 128, height: 132, data: {} }, false, sizes)).toEqual({ size: sizes.open, kept: icon });
    expect(foldTo({ width: 128, height: 132, data: { openSize: { width: 'wide' } } }, false, sizes)).toEqual({ size: sizes.open, kept: icon });
    expect(foldTo({ width: 192, height: 198, data: {} }, false, sizes).kept).toEqual({ foldedSize: { width: 192, height: 198 } });
  });

  it('keeps each size through a fold and an unfold', () => {
    const open = { width: 480, height: 600, data: {} as Record<string, unknown> };
    const folded = foldTo(open, true, sizes);
    const resized = { width: 64, height: 66, data: { ...open.data, ...folded.kept } };
    const unfolded = foldTo(resized, false, sizes);
    expect(unfolded.size).toEqual({ width: 480, height: 600 });
    expect(foldTo({ ...unfolded.size, data: { ...resized.data, ...unfolded.kept } }, true, sizes).size).toEqual({ width: 64, height: 66 });
  });
});

describe('pictureScale', () => {
  it('is how much bigger than its icon a folded card is drawn, by its width', () => {
    expect(pictureScale({ width: 128, height: 132 }, sizes.folded)).toBe(1);
    expect(pictureScale({ width: 256, height: 264 }, sizes.folded)).toBe(2);
    expect(pictureScale({ width: 64, height: 66 }, sizes.folded)).toBe(0.5);
  });

  it('is 1 for a frame with no width yet', () => {
    expect(pictureScale({ width: 0, height: 0 }, sizes.folded)).toBe(1);
    expect(pictureScale({ width: Number.NaN, height: 0 }, sizes.folded)).toBe(1);
  });
});

describe('foldedBounds', () => {
  it('lets a folded icon go from half its size to four times it', () => {
    expect(foldedBounds(sizes.folded)).toEqual({ least: { width: 64, height: 66 }, most: { width: 512, height: 528 } });
  });
});

describe('scrollToShow', () => {
  const list = { scrollTop: 100, clientHeight: 200 };
  it('leaves a row in view where it is, and scrolls just far enough to one above or below', () => {
    expect(scrollToShow(list, { top: 120, bottom: 160 })).toBe(100);
    expect(scrollToShow(list, { top: 40, bottom: 80 })).toBe(40);
    expect(scrollToShow(list, { top: 330, bottom: 370 })).toBe(170);
  });
  it('shows the top of a row taller than the list', () => {
    expect(scrollToShow(list, { top: 400, bottom: 700 })).toBe(400);
  });
});

describe('keptFrame', () => {
  const frame = { x: 10, y: 20, width: 360, height: 330 };

  it('keeps the saved height of a card grown round its rows when only its width was pulled', () => {
    expect(keptFrame(frame, { grown: 330, saved: 104 })).toEqual({ x: 10, y: 20, width: 360, height: 104 });
    expect(keptFrame({ ...frame, height: 330.6 }, { grown: 330, saved: 104 })).toMatchObject({ height: 104 });
  });

  it('keeps the height the handles gave once its height was pulled', () => {
    expect(keptFrame({ ...frame, height: 450 }, { grown: 330, saved: 104 })).toEqual({ ...frame, height: 450 });
    expect(keptFrame({ ...frame, height: 200 }, { grown: 330, saved: 104 })).toEqual({ ...frame, height: 200 });
  });

  it('keeps the frame as given on a card that did not grow', () => {
    expect(keptFrame(frame, { grown: undefined, saved: 104 })).toEqual(frame);
  });

  it('counts a pixel of rounding as no pull', () => {
    expect(heightPulled(104.5, 104)).toBe(false);
    expect(heightPulled(110, 104)).toBe(true);
  });
});
