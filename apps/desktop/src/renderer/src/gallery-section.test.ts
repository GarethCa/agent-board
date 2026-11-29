import { describe, expect, it } from 'vitest';
import { aloneRule, isGalleryHash, sectionInHash } from './gallery-section';

describe('isGalleryHash', () => {
  it('opens the gallery whole or one section of it, and no other page', () => {
    expect(isGalleryHash('#gallery')).toBe(true);
    expect(isGalleryHash('#gallery?section=gallery-fields')).toBe(true);
    expect(isGalleryHash('#gallery-todo')).toBe(false);
    expect(isGalleryHash('')).toBe(false);
  });
});

describe('sectionInHash', () => {
  it('reads the section to show alone', () => {
    expect(sectionInHash('#gallery?section=gallery-fields')).toBe('gallery-fields');
    expect(sectionInHash('#gallery?section=a%20b')).toBe('a b');
  });

  it('shows the whole gallery without one', () => {
    expect(sectionInHash('#gallery')).toBeNull();
    expect(sectionInHash('#gallery?section=')).toBeNull();
    expect(sectionInHash('#gallery-todo?section=x')).toBeNull();
  });
});

describe('aloneRule', () => {
  it('hides the sections that neither are nor hold the one shown, at both levels, and keeps the foot', () => {
    const rule = aloneRule('gallery-fields');
    expect(rule).toContain('.gallery > :not([data-testid="gallery-fields"], :has([data-testid="gallery-fields"]), .gallery-foot)');
    expect(rule).toContain('.gallery .component-gallery > :not(');
    expect(rule).toContain('display: none');
  });

  it('escapes the id', () => {
    expect(aloneRule('a"b')).toContain('[data-testid="a\\"b"]');
  });
});
