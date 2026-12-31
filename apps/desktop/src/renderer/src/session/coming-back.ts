import { surfaceKey, windowPanes, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';

/** A split as it was saved, whose tabs haven't all been looked for yet since its screen opened. */
export interface Returning {
  saved: WindowLayout;
  /** The tabs, by key, not known yet to be still there. */
  waiting: ReadonlySet<string>;
}

/** What to look for as a screen opens on `saved`: nothing for one that wasn't split. */
export function returningTo(saved: WindowLayout): Returning {
  const panes = windowPanes(saved);
  return { saved, waiting: new Set(panes.length < 2 ? [] : panes.flatMap((pane) => pane.tabs.map(surfaceKey))) };
}

/**
 * The tabs that went while the screen was away: those of the saved split not in `now`, each looked at once. One `known`
 * to be there (its list is read) has come back, and its going later is seen as it happens.
 */
export function goneSince({ saved, waiting }: Returning, now: WindowLayout, known: (surface: Surface) => boolean): { gone: Surface[]; next: Returning } {
  const here = new Set(windowPanes(now).flatMap((pane) => pane.tabs.map(surfaceKey)));
  const looked = windowPanes(saved).flatMap((pane) => pane.tabs.filter((tab) => waiting.has(surfaceKey(tab))));
  return {
    gone: looked.filter((tab) => !here.has(surfaceKey(tab))),
    next: { saved, waiting: new Set(looked.filter((tab) => here.has(surfaceKey(tab)) && !known(tab)).map(surfaceKey)) },
  };
}

/** What became of a tab that has gone. */
function went(surface: Surface): string {
  switch (surface.kind) {
    case 'shell':
      return 'A shell ended';
    case 'session':
      return surface.target.kind === 'shell' ? 'A shell ended' : 'An agent was removed';
    case 'simulator':
      return 'A simulator was turned off';
    case 'whiteboard':
      return 'A whiteboard was deleted';
    case 'review-page':
      return 'A review page was cleared';
    default:
      return 'A tab has gone';
  }
}

/** The one line a split comes back with when `gone` left it: undefined with nothing gone. */
export function goneWords(gone: readonly Surface[], saved: WindowLayout, now: WindowLayout, labelOf: (key: string) => string | undefined): string | undefined {
  const [first] = gone;
  if (first === undefined) return undefined;
  const keys = new Set(gone.map(surfaceKey));
  const left = windowPanes(saved).filter((pane) => pane.tabs.some((tab) => keys.has(surfaceKey(tab))));
  const closed = left.filter((pane) => !windowPanes(now).some((each) => each.id === pane.id)).length;
  if (gone.length > 1) return `${gone.length} tabs have gone${closed === 0 ? '' : closed === 1 ? ', so a side closed' : `, so ${closed} sides closed`}.`;
  if (closed > 0) return `${went(first)}, so its side closed.`;
  const side = left[0]!;
  const instead = side.active === surfaceKey(first) ? labelOf(windowPanes(now).find((pane) => pane.id === side.id)!.active) : undefined;
  return instead === undefined ? `${went(first)}.` : `${went(first)}. ${instead} is in its place.`;
}
