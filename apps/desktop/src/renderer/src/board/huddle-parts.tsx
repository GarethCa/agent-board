// What a huddle draws the same way at rest and opened: the view it rests in and the ⋯ rows that switch it, its
// helpers' icons, and its one button.
import { useContext, type ReactNode } from 'react';
import { GitMerge, Hammer, LayoutDashboard, PanelTop, PenLine, Play, Search, SquareTerminal } from 'lucide-react';
import { Button, usePendingAction } from '../ui';
import type { ModelEntry } from './menu-model';
import { HuddleViewsContext, TileActionsContext } from './tile';
import { stopPropagation } from './tile-parts';
import type { HelperKind, HuddleButton } from './huddle';
import { huddleViewOf, type HuddleView } from './huddle-view';
import { useViewSettings } from './view-settings';

export const HELPER_ICONS: Record<HelperKind, ReactNode> = {
  design: <PenLine aria-hidden />,
  build: <Hammer aria-hidden />,
  review: <Search aria-hidden />,
};

/**
 * The huddle's view: the one the board shows it in (switched by hand, or the card for an over huddle resting),
 * else the one Settings › Board says huddles open as.
 */
export function useHuddleView(nodeId: string): HuddleView {
  const views = useContext(HuddleViewsContext);
  return huddleViewOf(views, nodeId, useViewSettings().huddlesOpenAs);
}

/**
 * Switches the huddle to a view by hand, and it keeps it. The terminal shows at once; so does the board: switched
 * to it, the user is taken into the huddle's board, and comes back out to its card. The switch ignores its pressed icon,
 * so only Open the huddle's board goes in again from a tile already in the board view.
 */
export function useSwitchHuddleView(nodeId: string, chatSessionId: string): (view: HuddleView) => void {
  const { setHuddleView, openHuddleBoard } = useContext(TileActionsContext);
  return (view) => {
    setHuddleView(nodeId, view);
    if (view === 'board') openHuddleBoard(chatSessionId);
  };
}

const VIEWS: readonly { view: HuddleView; icon: ReactNode; label: string }[] = [
  { view: 'card', icon: <PanelTop aria-hidden />, label: 'Show as a card' },
  { view: 'terminal', icon: <SquareTerminal aria-hidden />, label: 'Show as a terminal' },
  { view: 'board', icon: <LayoutDashboard aria-hidden />, label: 'Show as a board' },
];

/** The ⋯ menu's rows that switch the tile to each other view, first in the menu (`huddleMenuEntries`). */
export function viewRows(view: HuddleView, onSwitch: (view: HuddleView) => void): ModelEntry[] {
  return VIEWS.filter((each) => each.view !== view).map((each) => ({ id: `huddle-view-${each.view}`, label: each.label, icon: each.icon, onSelect: () => onSwitch(each.view) }));
}

/** Its one button, at rest and opened. Merge opens the pull request, where the merge stays the user's click: the huddle never merges itself. */
export function OneButton({
  button,
  onOpen,
  onMerge,
  onWake,
  onRead,
  className = 'hybrid-tile-act',
}: {
  button: HuddleButton;
  onOpen(): void;
  onMerge(): void;
  onWake(): Promise<void>;
  onRead(): void;
  /** Its place on the tile that draws it: Classic's footer by default. */
  className?: string;
}) {
  const { pending, run } = usePendingAction();
  const press = () => {
    if (button.kind === 'open') return onOpen();
    if (button.kind === 'merge') return onMerge();
    if (button.kind === 'read') return onRead();
    void run(onWake);
  };
  return (
    <Button
      size="xs"
      variant={button.prominent ? 'primary' : 'secondary'}
      icon={button.kind === 'merge' ? <GitMerge /> : button.kind === 'wake' ? <Play /> : undefined}
      className={`${className} huddle-act nodrag`}
      data-testid="tile-act"
      data-kind={button.kind}
      data-prominent={button.prominent || undefined}
      data-on-hover={button.onHover}
      title={button.kind === 'merge' ? 'Open its pull request, to merge it there' : button.kind === 'read' ? 'Mark its watches’ news read' : undefined}
      disabled={pending}
      onClick={press}
      onDoubleClick={stopPropagation}
    >
      {button.label}
    </Button>
  );
}
