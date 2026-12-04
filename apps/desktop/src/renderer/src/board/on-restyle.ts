/**
 * The root's attributes that restyle the page without resizing it: its theme (a theme pack brings its own fonts), its
 * design, and Simplified's technical parts. Not `style` (a zone's properties) or `class` (a capture), which change no
 * text's width.
 */
export const RESTYLE_ATTRIBUTES = ['data-theme', 'data-design', 'data-technical'];

/** Where the page's restyles come from: the root, the style sheets in <head>, and the fonts. */
export interface RestyleSources {
  root: Node;
  head: Node;
  fonts: Pick<FontFaceSet, 'ready' | 'addEventListener' | 'removeEventListener'> | undefined;
}

const pageSources = (): RestyleSources => ({ root: document.documentElement, head: document.head, fonts: document.fonts });

/**
 * Calls `changed` whenever the page's styles change while a box keeps its size: a font loads, a style sheet is added to
 * or taken from <head>, or one of `RESTYLE_ATTRIBUTES` is set on the root. Not on a frame: a hidden window draws none.
 * Returns the call that stops watching.
 */
export function onRestyle(changed: () => void, { root, head, fonts }: RestyleSources = pageSources()): () => void {
  const restyled = new MutationObserver(() => changed());
  restyled.observe(root, { attributes: true, attributeFilter: RESTYLE_ATTRIBUTES });
  restyled.observe(head, { childList: true });
  let live = true;
  void fonts?.ready.then(() => {
    if (live) changed();
  });
  const loaded = () => changed();
  fonts?.addEventListener('loadingdone', loaded);
  return () => {
    live = false;
    restyled.disconnect();
    fonts?.removeEventListener('loadingdone', loaded);
  };
}
