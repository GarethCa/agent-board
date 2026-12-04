import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { POPUP_FROST_DEFAULT, POPUP_FROST_MAX, POPUP_FROST_STEP, popupFrostOf, popupFrostScrim, popupFrostText, storedPopupFrost } from './popup-frost';

const read = (...path: string[]) => readFileSync(join(import.meta.dirname, '..', ...path), 'utf8');
const app = read('app.css');
const tokens = read('tokens.css');
const rule = (selector: string) => new RegExp(`\\n${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`).exec(app)?.[1] ?? '';

describe('how heavy the frost behind a pop-up is', () => {
  it('is halfway by default: the frost it always had', () => {
    expect(POPUP_FROST_DEFAULT).toBe(POPUP_FROST_MAX / 2);
    expect(popupFrostOf(undefined)).toBe(POPUP_FROST_DEFAULT);
  });

  it('carries the old Frosted switch over: off is the clear end, on the default', () => {
    expect(popupFrostOf('off')).toBe(0);
    expect(popupFrostOf('on')).toBe(POPUP_FROST_DEFAULT);
  });

  it('reads a stored level, kept within the slider and on its notches, and the default for anything else', () => {
    expect(POPUP_FROST_DEFAULT % POPUP_FROST_STEP).toBe(0);
    expect(popupFrostOf('0')).toBe(0);
    expect(popupFrostOf('80')).toBe(80);
    expect(popupFrostOf('72')).toBe(70);
    expect(popupFrostOf('73')).toBe(75);
    expect(popupFrostOf(String(POPUP_FROST_MAX))).toBe(POPUP_FROST_MAX);
    expect(popupFrostOf('250')).toBe(POPUP_FROST_MAX);
    expect(popupFrostOf('-5')).toBe(0);
    expect(popupFrostOf('heavy')).toBe(POPUP_FROST_DEFAULT);
    expect(popupFrostOf('')).toBe(POPUP_FROST_DEFAULT);
  });

  it('stores nothing for the default, and the level, on its notch, for any other', () => {
    expect(storedPopupFrost(POPUP_FROST_DEFAULT)).toBeUndefined();
    expect(storedPopupFrost(0)).toBe('0');
    expect(storedPopupFrost(72.4)).toBe('70');
    expect(storedPopupFrost(POPUP_FROST_DEFAULT + 1)).toBeUndefined();
    expect(storedPopupFrost(140)).toBe(String(POPUP_FROST_MAX));
    for (const level of [0, 25, POPUP_FROST_DEFAULT, 90, POPUP_FROST_MAX]) expect(popupFrostOf(storedPopupFrost(level))).toBe(level);
  });
});

describe('a level, read out', () => {
  it('names the two ends and the default, and says of any other which side of the default it is', () => {
    expect(popupFrostText(0)).toBe('Clear: dimmed, no blur');
    expect(popupFrostText(POPUP_FROST_DEFAULT)).toBe('The frost it always had');
    expect(popupFrostText(POPUP_FROST_MAX)).toBe('The heaviest frost');
    expect(popupFrostText(30)).toBe('Lighter than usual, 30%');
    expect(popupFrostText(70)).toBe('Heavier than usual, 70%');
  });
});

describe('the backdrop behind a pop-up', () => {
  it('is frosted at any level past the clear end, with its share of the heaviest frost', () => {
    expect(popupFrostScrim(0)).toEqual({});
    expect(popupFrostScrim(POPUP_FROST_DEFAULT)).toEqual({ 'data-frost': true, style: { '--popup-frost': 0.5 } });
    expect(popupFrostScrim(POPUP_FROST_MAX)).toEqual({ 'data-frost': true, style: { '--popup-frost': 1 } });
  });

  it('at the clear end only dims the board, with no filter at all', () => {
    const plain = rule('.agent-popup-scrim');
    expect(plain).not.toMatch(/backdrop-filter/);
    expect(plain).toMatch(/background: var\(--scrim-popup\);/);
  });

  it('frosted, mixes the blur and the dim from one level: plain to the frost on the first half, on to the heaviest on the second', () => {
    const frosted = rule('.agent-popup-scrim[data-frost]');
    expect(frosted).toMatch(/--popup-frost-light: clamp\(0, var\(--popup-frost\) \* 2, 1\);/);
    expect(frosted).toMatch(/--popup-frost-heavy: clamp\(0, var\(--popup-frost\) \* 2 - 1, 1\);/);
    expect(frosted).toMatch(/backdrop-filter: blur\(calc\(var\(--blur-popup\) \* var\(--popup-frost-light\) \+ \(var\(--blur-popup-heavy\) - var\(--blur-popup\)\) \* var\(--popup-frost-heavy\)\)\);/);
    expect(frosted).toMatch(
      /background: color-mix\(in srgb, var\(--scrim-popup-heavy\) calc\(var\(--popup-frost-heavy\) \* 100%\), color-mix\(in srgb, var\(--scrim-popup-frost\) calc\(var\(--popup-frost-light\) \* 100%\), var\(--scrim-popup\)\)\);/,
    );
  });

  it('is heavier at the far end than the frost it always had: more blur, a deeper dim', () => {
    const px = (name: string) => Number(new RegExp(`${name}: (\\d+)px;`).exec(tokens)?.[1]);
    const share = (name: string) => Number(new RegExp(`${name}: color-mix\\(in srgb, var\\(--surface\\) (\\d+)%, transparent\\);`).exec(tokens)?.[1]);
    expect(px('--blur-popup-heavy')).toBeGreaterThan(px('--blur-popup'));
    expect(share('--scrim-popup-heavy')).toBeGreaterThan(share('--scrim-popup'));
    expect(share('--scrim-popup-heavy')).toBeLessThan(share('--scrim-popup-solid'));
  });

  it('with reduced transparency asked for, drops the blur for a solid dim at any frosted level', () => {
    const media = app.slice(app.indexOf('@media (prefers-reduced-transparency: reduce)'));
    expect(media).toMatch(/^@media \(prefers-reduced-transparency: reduce\) \{\s*\.agent-popup-scrim\[data-frost\] \{\s*backdrop-filter: none;\s*background: var\(--scrim-popup-solid\);/);
  });
});
