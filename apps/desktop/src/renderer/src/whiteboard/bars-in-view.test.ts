import { describe, expect, it } from 'vitest';
import { intoView } from './bars-in-view';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const SHEET = box(100, 100, 900, 600);

describe("a picked thing's bar, kept on the sheet", () => {
  it('stays where it is while all of it shows', () => {
    expect(intoView(box(300, 200, 400, 90), box(400, 300, 100, 100), SHEET)).toEqual({ x: 0, y: 0 });
  });

  it('comes in from each side it is past', () => {
    expect(intoView(box(800, 200, 400, 90), box(900, 300, 100, 100), SHEET)).toEqual({ x: -208, y: 0 });
    expect(intoView(box(0, 200, 400, 90), box(150, 300, 100, 100), SHEET)).toEqual({ x: 108, y: 0 });
  });

  it('goes under the thing when there is no room over it', () => {
    expect(intoView(box(300, 20, 400, 90), box(450, 120, 100, 100), SHEET)).toEqual({ x: 0, y: 248 });
  });

  it('comes down over a thing too tall to go under', () => {
    expect(intoView(box(300, 20, 400, 90), box(300, 120, 400, 560), SHEET)).toEqual({ x: 0, y: 88 });
  });

  it('keeps clear of the tools at the foot of the sheet', () => {
    expect(intoView(box(300, 500, 400, 90), box(450, 600, 100, 90), SHEET, { foot: 560 })).toEqual({ x: 0, y: -38 });
    expect(intoView(box(300, 20, 400, 90), box(450, 120, 100, 100), SHEET, { foot: 340 })).toEqual({ x: 0, y: 88 });
  });

  it("keeps clear of the sections' tabs at its head", () => {
    expect(intoView(box(300, 120, 400, 90), box(450, 220, 100, 100), SHEET, { head: 150 })).toEqual({ x: 0, y: 248 });
    expect(intoView(box(300, 120, 400, 90), box(300, 220, 400, 450), SHEET, { head: 150 })).toEqual({ x: 0, y: 38 });
  });

  it('goes under a section with no room over it, or as low as it can, and never over its top', () => {
    expect(intoView(box(120, 60, 300, 40), box(100, 110, 500, 400), SHEET, { foot: 660, section: true })).toEqual({ x: 0, y: 462 });
    expect(intoView(box(120, 60, 300, 40), box(100, 110, 500, 520), SHEET, { foot: 660, section: true })).toEqual({ x: 0, y: 552 });
    expect(intoView(box(120, 200, 300, 40), box(100, 250, 500, 600), SHEET, { foot: 660, section: true })).toEqual({ x: 0, y: 0 });
  });

  it("is never on the sections' tabs, with only the foot of a section in sight", () => {
    expect(intoView(box(120, -250, 300, 40), box(100, -200, 500, 320), SHEET, { head: 150, foot: 660, section: true })).toEqual({ x: 0, y: 408 });
  });

  it('shows its start when it is too wide for the sheet', () => {
    expect(intoView(box(50, 200, 1200, 90), box(600, 300, 100, 100), SHEET)).toEqual({ x: 58, y: 0 });
  });

  it('goes with what is picked once that is out of sight', () => {
    expect(intoView(box(1000, 200, 400, 90), box(1150, 300, 100, 100), SHEET)).toEqual({ x: 0, y: 0 });
  });
});
