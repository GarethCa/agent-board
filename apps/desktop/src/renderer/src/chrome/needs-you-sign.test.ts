import { describe, expect, it } from 'vitest';
import { signTop, signWords } from './needs-you-sign';

// On a board 1280 px wide: the islands' row is 14 to 60 px down.
const sign = { x: 1160, width: 98, height: 18 };
const top = (window: { x: number; y: number; width: number; height: number }) => signTop(sign, 37, window);

describe('what the Needs-you sign says', () => {
  it('is who needs you here and on other boards, or nothing', () => {
    expect(signWords(1, 0)).toBe('1 needs you');
    expect(signWords(2, 3)).toBe('2 need you · 3 elsewhere');
    expect(signWords(0, 1)).toBe('1 needs you elsewhere');
    expect(signWords(0, 3)).toBe('3 need you elsewhere');
    expect(signWords(0, 0)).toBeUndefined();
  });
});

describe('where the Needs-you sign goes', () => {
  it('is level with the islands while the window is below them, or clear to a side', () => {
    expect(top({ x: 24, y: 68, width: 1232, height: 660 })).toBe(28);
    expect(top({ x: 300, y: 16, width: 700, height: 700 })).toBe(28);
  });

  it('is in the middle of what is free above a pop-up that reaches into the row, as one clear of the traffic lights does', () => {
    expect(top({ x: 16, y: 48, width: 1248, height: 700 })).toBe(15);
    expect(top({ x: 16, y: 26, width: 1248, height: 700 })).toBe(4);
  });

  it('is left out rather than drawn over the window', () => {
    expect(top({ x: 16, y: 16, width: 1248, height: 700 })).toBeUndefined();
    expect(top({ x: 0, y: 0, width: 1280, height: 800 })).toBeUndefined();
  });
});
