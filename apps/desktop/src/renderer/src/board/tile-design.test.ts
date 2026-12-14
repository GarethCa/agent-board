import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TILE_DESIGN, defaultTileDesign, setTileDesign, TILE_DESIGN_CHOICES, TILE_DESIGNS, tileDesignOf } from './tile-design';

describe('the tile design', () => {
  it('is Porthole until another is picked', () => {
    expect(DEFAULT_TILE_DESIGN).toBe('porthole');
    expect(tileDesignOf(undefined)).toBe('porthole');
  });

  it('reads back each design Settings offers', () => {
    for (const design of TILE_DESIGN_CHOICES) expect(tileDesignOf(design)).toBe(design);
  });

  it("reads one Settings doesn't offer as the default, so the switch always has a choice picked", () => {
    for (const design of TILE_DESIGNS) expect(TILE_DESIGN_CHOICES).toContain(tileDesignOf(design));
  });

  it("falls back to Porthole for one this version doesn't know", () => {
    expect(tileDesignOf('stained-glass')).toBe('porthole');
  });

  it('falls back to the default it is given', () => {
    expect(tileDesignOf(undefined, 'current')).toBe('current');
    expect(tileDesignOf('stained-glass', 'shelf')).toBe('shelf');
    expect(tileDesignOf('porthole', 'current')).toBe('porthole');
  });

  it('offers Porthole first, as the default, then Classic and Shelf', () => {
    expect(TILE_DESIGN_CHOICES).toEqual(['porthole', 'current', 'shelf']);
  });
});

describe("a window's default tile design", () => {
  it('is Porthole with nothing in its query', () => {
    expect(defaultTileDesign('')).toBe('porthole');
    expect(defaultTileDesign('?appearance=light')).toBe('porthole');
  });

  it('is the one its query names, so specs written for Classic keep it', () => {
    expect(defaultTileDesign('?tileDesign=current')).toBe('current');
    expect(defaultTileDesign('?appearance=light&tileDesign=shelf')).toBe('shelf');
  });

  it("is Porthole when its query names one Settings doesn't offer", () => {
    expect(defaultTileDesign('?tileDesign=stained-glass')).toBe('porthole');
    expect(defaultTileDesign('?tileDesign=')).toBe('porthole');
  });
});

describe('picking a tile design', () => {
  const saved = new Map<string, string>();
  beforeEach(() => {
    saved.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps each pick, Classic too, so it reads back over the default', () => {
    for (const design of TILE_DESIGN_CHOICES) {
      setTileDesign(design);
      expect(saved.get('agent-board.tile-design')).toBe(design);
      expect(tileDesignOf(saved.get('agent-board.tile-design'))).toBe(design);
    }
  });
});
