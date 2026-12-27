// The closed tabs of a pop-up: one list for its row (its views and helpers) and for the panes of every session it shows.
import { handTab } from '../../session/reopen-tab';
import { dropKey } from '../../session/shell-moves';
import type { ClosedIn } from '../../session/use-reopening';

const keyOf = (sessionId: string) => dropKey({ kind: 'agent', id: sessionId });

export function closedInPopUp({ own, helpers, popped, views, shown, pick }: {
  /** The session the pop-up is of, by its id; its helpers', and those of them in windows of their own. */
  own: string;
  helpers: readonly string[];
  popped: readonly string[];
  /** The keys of the views it has now. */
  views: readonly string[];
  /** The sessions whose panes are drawn: one, or a split's two. */
  shown: readonly string[];
  /** Picks a tab of the row, as a click does. */
  pick(key: string): void;
}): ClosedIn {
  const here = helpers.filter((id) => !popped.includes(id));
  const sessions = [own, ...here, ...shown];
  return {
    window: keyOf(own),
    can: ({ owner, tab }) => (tab.kind === 'row' ? views.includes(tab.key) || here.includes(tab.key) : sessions.some((id) => keyOf(id) === owner)),
    show(tab) {
      if (tab.tab.kind === 'row') return pick(tab.tab.key);
      // Its own panes reopen it, once they are drawn.
      handTab(tab);
      const session = sessions.find((id) => keyOf(id) === tab.owner);
      if (session !== undefined && !shown.includes(session)) pick(session);
    },
  };
}
