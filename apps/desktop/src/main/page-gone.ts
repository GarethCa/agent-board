import type { WebContents } from 'electron';

/** A watch over pages: `gone` hears each one it is given close or reload, by its id, however often it is given. */
export function pageGoneWatch(gone: (id: number) => void): (page: WebContents) => void {
  const watched = new WeakSet<WebContents>();
  return (page) => {
    if (watched.has(page)) return;
    watched.add(page);
    const { id } = page;
    page.once('destroyed', () => gone(id));
    page.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) gone(id);
    });
  };
}
