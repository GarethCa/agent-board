import { useEffect, useState } from 'react';
import { ToastView } from '../ui';
import { askBoardsHint } from './boards-hint';

/**
 * Whether the one-time hint that there can be more than one board is up: asked once, when the board has loaded and the
 * boards are listed, on an install that had a board before there were several (`askBoardsHint`). Seen is saved as
 * it shows. `dismiss` puts it away.
 */
export function useBoardsHint(loaded: boolean, boards: number): { shown: boolean; dismiss(): void } {
  const [asked, setAsked] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!loaded || boards === 0 || asked) return;
    setAsked(true);
    void askBoardsHint(window.agentBoard.view, boards).then((show) => {
      if (show) setShown(true);
    });
  }, [loaded, boards, asked]);
  return { shown, dismiss: () => setShown(false) };
}

/**
 * The hint itself: a toast under the top-left island, by the board's name. Rename this one renames the board in the
 * island; Show me opens the board menu, with its Boards section.
 */
export function BoardsHint({ onRename, onShowMe, onDismiss }: { onRename(): void; onShowMe(): void; onDismiss(): void }) {
  return (
    <div className="boards-hint" data-testid="boards-hint" role="status">
      <ToastView
        message="New: you can have more than one board."
        action={{ label: 'Rename this one', onClick: onRename }}
        secondary={{ label: 'Show me', onClick: onShowMe }}
        onDismiss={onDismiss}
      />
    </div>
  );
}
