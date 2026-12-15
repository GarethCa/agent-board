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
  fonts: (Pick<FontFaceSet, 'ready' | 'addEventListener' | 'removeEventListener'> & Partial<Pick<FontFaceSet, 'status'>>) | undefined;
}

const pageSources = (): RestyleSources => ({ root: document.documentElement, head: document.head, fonts: document.fonts });

/**
 * Calls `changed` whenever the page's styles change while a box keeps its size: a font loads, a style sheet is added to
 * or taken from <head>, or one of `RESTYLE_ATTRIBUTES` is set on the root. Not on a frame: a hidden window draws none.
 * Also once the fonts are ready, unless `fontsReady` is false: the caller knows they were when it measured.
 * Returns the call that stops watching.
 */
export function onRestyle(changed: () => void, { root, head, fonts }: RestyleSources = pageSources(), fontsReady = true): () => void {
  const restyled = new MutationObserver(() => changed());
  restyled.observe(root, { attributes: true, attributeFilter: RESTYLE_ATTRIBUTES });
  restyled.observe(head, { childList: true });
  let live = true;
  if (fontsReady)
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

/**
 * A count of the page's restyles, for `useSyncExternalStore`: what is measured from the page's styles (an item's fit
 * to its text) is measured again when it changes. One watch for everyone subscribed, started with the first and stopped
 * with the last. The fonts being ready counts only if a font was loading when the count was read while unwatched (so
 * something was measured without it), has loaded since that read (the set's `ready` is a new promise for each load), or
 * is loading still: a board mounting long after its fonts loaded measures once.
 */
export function restyleCount(sources?: RestyleSources) {
  let count = 0;
  const listeners = new Set<() => void>();
  let unwatch: (() => void) | undefined;
  let readWhileLoading = false;
  let readyWhenRead: Promise<FontFaceSet> | undefined;
  const fonts = () => (sources ?? pageSources()).fonts;
  const loading = () => fonts()?.status !== 'loaded';
  return {
    subscribe(listener: () => void): () => void {
      if (!unwatch) {
        const loadedSinceRead = readyWhenRead !== undefined && fonts()?.ready !== readyWhenRead;
        const waits = readWhileLoading || loadedSinceRead || loading();
        readWhileLoading = false;
        readyWhenRead = undefined;
        unwatch = onRestyle(
          () => {
            count++;
            for (const known of listeners) known();
          },
          sources,
          waits,
        );
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        unwatch?.();
        unwatch = undefined;
      };
    },
    snapshot(): number {
      if (!unwatch) {
        if (loading()) readWhileLoading = true;
        readyWhenRead ??= fonts()?.ready;
      }
      return count;
    },
  };
}
