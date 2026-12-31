import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CharacterStyleChoices } from '../chrome/CharactersSetting';
import { CHARACTER_STYLE_LABELS, characterMotionOf, characterStyleOf, drawnStyleOf } from './characters';

describe('the Characters setting', () => {
  it('is Classic unless another style is stored', () => {
    expect(characterStyleOf(undefined)).toBe('bean');
    expect(characterStyleOf('sparkles')).toBe('bean');
    for (const style of ['off', 'soft', 'lamp', 'bean', 'pebble', 'pixel']) expect(characterStyleOf(style)).toBe(style);
  });

  it('calls Bean & Block Classic, under the id it was always stored by', () => {
    expect(CHARACTER_STYLE_LABELS.bean).toBe('Classic');
  });

  it('draws Classic where a character always shows, with Characters off', () => {
    expect(drawnStyleOf('off')).toBe('bean');
    expect(drawnStyleOf('lamp')).toBe('lamp');
  });

  it('moves on a change unless Still is stored', () => {
    expect(characterMotionOf(undefined)).toBe('move');
    expect(characterMotionOf('wobble')).toBe('move');
    expect(characterMotionOf('still')).toBe('still');
  });

  it("previews each style's two bodies large, in the pose with the most distinct silhouette", () => {
    const html = renderToStaticMarkup(createElement(CharacterStyleChoices));
    expect(html).not.toContain('role="img"');
    const previews = [...html.matchAll(/data-pose="([^"]+)"[^>]*data-body="(\w+)" data-style="(\w+)"[^>]*height="(\d+)"/g)].map((found) => found.slice(1, 5).join('/'));
    expect(previews).toEqual(['soft', 'lamp', 'bean', 'pebble', 'pixel'].flatMap((style) => [`done/bean/${style}/40`, `done/block/${style}/40`]));
  });
});
