import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { History, Undo2 } from 'lucide-react';
import type { WhiteboardChange } from '@agent-board/daemon/protocol';
import { Button, Island, scrollIntoTrack, ToolButton, usePendingAction, useRovingTabs, useSidewaysScroll } from '../ui';
import type { HistoryFollowed, HistoryState } from './follow-history';
import { changeSays, pickSays, shownChange, undoOff } from './history-words';
import { authorName, inkOf, whenDrawn, type Inks } from './sections';
import { WhiteboardStoreContext } from './whiteboards';

/** How far the track's edges fade, in px: `--space-6`, as `whiteboard.css` draws it. */
const FADE = 24;
const NONE: HistoryState = { changes: [], earlier: false, failed: false };

/** What was changed on whiteboard `id`, live, and `more` to go further back. */
export function useHistory(id: string): HistoryState & { more(): void } {
  const store = useContext(WhiteboardStoreContext);
  const [state, setState] = useState(NONE);
  const followed = useRef<HistoryFollowed>(undefined);
  useEffect(() => {
    const following = store.history(id, setState);
    followed.current = following;
    return following.stop;
  }, [store, id]);
  return { ...state, more: () => followed.current?.more() };
}

interface HistoryStripProps {
  history: HistoryState & { more(): void };
  inks: Inks;
  /** The change picked, whose things are outlined on the sheet; with none the strip says the latest, and undoes nothing. */
  picked: number | undefined;
  onPick(change: WhiteboardChange): void;
  /** Undoes it alone: over once it has been asked for. */
  onUndo(change: WhiteboardChange): Promise<void>;
  /** Folds it away, on a narrow sheet, where it has the tools' place. */
  onFold: (() => void) | undefined;
}

/** Whether there is any history to show, or a failure to read it. */
export const hasHistory = ({ changes, failed }: HistoryState): boolean => failed || changes.length > 0;

/** The whiteboard's history along its foot: a tick a change in its author's ink, what the one picked did, and its undo. */
export function HistoryStrip({ history: { changes, earlier, failed, more }, inks, picked, onPick, onUndo, onFold }: HistoryStripProps) {
  const track = useRef<HTMLDivElement>(null);
  const shown = shownChange(changes, picked);
  const { pending, run } = usePendingAction();
  useSidewaysScroll(track, true);
  // It stays as far from its newest end as it was: at the end as changes come, and where it is as older ones do.
  const fromEnd = useRef(0);
  useLayoutEffect(() => {
    const { current } = track;
    if (current !== null) current.scrollLeft = current.scrollWidth - current.clientWidth - fromEnd.current;
  }, [changes.length, changes[0]?.change]);
  useEffect(() => {
    if (picked !== undefined) scrollIntoTrack(track.current!, track.current?.querySelector('[aria-selected="true"]'), FADE);
  }, [picked]);
  const move = useRovingTabs({
    list: track,
    ids: changes.map(({ change }) => `${change}`),
    value: `${shown?.change}`,
    onChange: (id) => onPick(changes.find(({ change }) => `${change}` === id)!),
  });
  if (shown === undefined && !failed) return null;
  const did = (change: WhiteboardChange) => `${authorName(change.by)} ${changeSays(change, changes.find((each) => each.change === change.undoes))}`;
  const why = shown === undefined ? undefined : undoOff(shown);
  return (
    <Island className="whiteboard-history" role="group" aria-label="History" data-testid="whiteboard-history">
      {onFold === undefined ? <History className="whiteboard-history-icon" aria-hidden /> : <ToolButton className="whiteboard-history-fold" label="Hide the history" icon={<History />} onClick={onFold} />}
      <b className="whiteboard-wide-only">History</b>
      {earlier && (
        <Button variant="ghost" size="xs" onClick={more}>
          Earlier
        </Button>
      )}
      <div className="whiteboard-history-ticks">
        <div
          ref={track}
          className="whiteboard-history-track"
          role="tablist"
          aria-label="Changes"
          onKeyDown={move}
          onScroll={({ currentTarget: at }) => (fromEnd.current = at.scrollWidth - at.clientWidth - at.scrollLeft)}
        >
          {changes.map((change) => {
            const on = change.change === shown?.change;
            return (
              <button
                key={change.change}
                type="button"
                role="tab"
                className="whiteboard-tick"
                data-undone={change.undoneBy !== null || undefined}
                aria-selected={change.change === picked}
                tabIndex={on ? 0 : -1}
                aria-label={`${whenDrawn(change.at, new Date())}, ${did(change)}`}
                title={`${did(change)}\n${pickSays(change)}`}
                style={{ color: inkOf(inks, change.by) }}
                onClick={() => onPick(change)}
              />
            );
          })}
        </div>
      </div>
      {failed ? (
        <span className="whiteboard-history-says" role="alert">
          Could not read the history
        </span>
      ) : (
        <span className="whiteboard-history-says" title={did(shown!)} data-testid="whiteboard-history-says">
          {whenDrawn(shown!.at, new Date())} · {did(shown!)}
        </span>
      )}
      {/* Only for a change that was picked: the latest, shown with none picked, may be another by the time it is pressed. */}
      {shown !== undefined && shown.change === picked && (
        // The reason is on what is round it: a disabled button hears no pointer.
        <span className="whiteboard-history-undo" title={why}>
          <Button
            variant="ghost"
            size="sm"
            icon={<Undo2 />}
            aria-label="Undo this change"
            // Its words are hidden on a narrow sheet.
            tooltip={onFold !== undefined && why === undefined ? 'Undo this change' : undefined}
            disabled={why !== undefined}
            loading={pending}
            onClick={() => void run(() => onUndo(shown))}
          >
            <span className="whiteboard-wide-only">Undo this change</span>
          </Button>
        </span>
      )}
    </Island>
  );
}
