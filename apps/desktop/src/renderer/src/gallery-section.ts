import { useSyncExternalStore } from 'react';

/** Whether `hash` opens the dev gallery: `#gallery`, or `#gallery?section=<id>` for one of its sections alone. */
export function isGalleryHash(hash: string): boolean {
  return hash === '#gallery' || hash.startsWith('#gallery?');
}

/** The test id `hash` shows alone (`#gallery?section=<id>`), or null for the whole gallery. */
export function sectionInHash(hash: string): string | null {
  if (!isGalleryHash(hash)) return null;
  const section = new URLSearchParams(hash.slice('#gallery?'.length)).get('section');
  return section === null || section === '' ? null : section;
}

/**
 * The rule that hides every section of the gallery, and of the component gallery stacked inside it, but the one that is or
 * holds the element with test id `id`. Nothing then sits above that section, so a section that grows moves none of
 * another's shots. The foot stays: it keeps the page's end a screen below the section.
 */
export function aloneRule(id: string): string {
  const target = `[data-testid="${id.replace(/["\\]/g, '\\$&')}"]`;
  const others = `:not(${target}, :has(${target}), .gallery-foot)`;
  return `.gallery > ${others}, .gallery .component-gallery > ${others} { display: none !important; }`;
}

const subscribe = (changed: () => void) => {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
};

/** The section the window's hash shows alone, kept current as the hash changes. */
export function useGallerySection(): string | null {
  return useSyncExternalStore(subscribe, () => sectionInHash(location.hash));
}
