import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, Maximize2, Minimize2, Pin, SquareArrowDownLeft, Trash2, X } from 'lucide-react';
import { BackToTileButton } from '../board/BackToTile';
import { pressed } from '../keys/registry';
import { Button, IconButton, PopOutButton, type MenuEntry } from '../ui';
import { MoreMenu } from '../board/MoreMenu';
import { WindowHead } from './WindowHead';
import { useViewSettingsLoaded } from '../board/view-settings';
import { useSidebarCollapsed } from './use-sidebar-collapsed';
import { SessionBody, type WindowContent } from './SessionBody';
import { useLeaveKeys } from '../keys/escape-hatch';
import { ShownWindowCloseProvider, useCloseKey } from './close-key';
import { useExtendedShortcuts } from '../keys/extended-shortcuts';
import type { AttachState } from './TerminalPane';
import { dropKey } from './shell-moves';
import { useHomeDir } from './SessionDetails';
import { tildify } from '@agent-board/daemon/text-words';
import { EDGES } from '../windows/window-frame';
import { NavButtons, NavCount, useMinimiseOnClickOutside, useNavKeys, useWindowFrame, type BoardFrame, type WindowNav } from './window-chrome';

interface SessionWindowProps {
  content: WindowContent;
  /** What the window's title bar calls the session. */
  title: string;
  /** On the board, over everything else; or filling an OS window of its own. */
  placement: 'board' | 'own-window';
  /** Closes the window. The session keeps running. */
  onClose(): void;
  /** Deletes the session, asking first if need be (the window closes with it). Absent where the board can't. */
  onDelete?(): void;
  /** Minimises it to the board's dock. */
  onMinimise?(): void;
  /** Whether it is pinned to the dock, and a toggle for that: given only while the Dock setting is Only what I pin. */
  pin?: { pinned: boolean; onToggle(): void } | undefined;
  /** What the Minimise button's tooltip says: it goes to the dock unless the Dock setting leaves the window out of it. */
  minimiseTip?: string | undefined;
  /** Pops it out into its own OS window. */
  onPopOut?(): void;
  /** Pops it back in, onto the board. */
  onPopIn?(): void;
  /** A line about the session shown above its terminal, e.g. why it is not asking yet. */
  notice?: ReactNode;
  /** Steps through the other sessions of its group: on the board only. */
  nav?: WindowNav | undefined;
  /** On the board: where the window is and its size, and how to change them (resizing, Maximise and Restore). */
  frame?: BoardFrame;
}

/**
 * The window that shows a shell tile's panes, a window of joined tabs, or a session not yet listed, on the board or
 * popped out; an agent's is its view's (`AgentSessionWindow`). A header with its name and folder, and its window
 * buttons; its details on the left; its terminal, dark. On the board it has labelled Minimise and Pop out buttons, ⋯ with
 * Delete in it, then – back to its tile; popped out, its header holds the OS window's traffic lights on macOS and Back to board. Closing
 * or minimising it detaches; the session keeps running.
 */
export function SessionWindow(props: SessionWindowProps) {
  // Not drawn before the saved settings are read: it would draw with the defaults first, then change.
  return useViewSettingsLoaded() ? <SessionWindowShown {...props} /> : null;
}

/** What its ⋯ holds: on the board Delete, for a window of one session; in a window of its own Close window. */
export function sessionWindowMenu({ kind, placement, onDelete, onClose }: { kind: WindowContent['kind']; onDelete?: (() => void) | undefined } & Pick<SessionWindowProps, 'placement' | 'onClose'>): MenuEntry[] {
  if (placement === 'own-window') return [{ label: 'Close window', icon: <X />, onSelect: onClose }];
  if (kind === 'tabs' || onDelete === undefined) return [];
  return [{ label: kind === 'shell' ? 'Delete shell' : 'Delete agent', icon: <Trash2 />, danger: true, onSelect: onDelete }];
}

function SessionWindowShown({ content, title, placement, onClose, onDelete, onMinimise, pin, minimiseTip = 'Minimise to the dock; it keeps running', onPopOut, onPopIn, notice, nav, frame }: SessionWindowProps) {
  const shell = content.kind === 'shell' ? content.shell : undefined;
  const [attach, setAttach] = useState<AttachState>('attaching');
  // Its details strip opens collapsed to its rail in each window.
  const root = useRef<HTMLDivElement>(null);
  const [detailsCollapsed, setDetailsCollapsed] = useSidebarCollapsed(false, root);
  const name = shell?.name ?? title;
  const home = useHomeDir();
  // A shell's folder with its home written as `~`, as the details write it; its title keeps the full path.
  const where = shell === undefined ? undefined : tildify(shell.cwd, home);
  const placed = useWindowFrame(root, frame);
  const menu = sessionWindowMenu({ kind: content.kind, placement, onDelete, onClose });
  useNavKeys(nav);
  // The header takes the focus (⌘J's way out) only with the extended keys on; off, a click on it leaves the focus as before.
  const extended = useExtendedShortcuts();
  useMinimiseOnClickOutside(root, placement === 'board' ? onMinimise : undefined);
  // Esc from its header (⌘J has the focus there), or ⌘Esc from anywhere in it: minimised, the focus on its tile.
  useLeaveKeys(root, onMinimise);
  // ⌘W: on the board, closes the window, from anywhere in the board's window.
  const closeOnBoard = useCloseKey(root, placement === 'board' ? onClose : undefined);

  // ⌘I shows or hides the details.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('window.details', event)) return;
      event.preventDefault();
      setDetailsCollapsed((collapsed) => !collapsed);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Session window"
      className={`session-window session-window-${placement}`}
      data-testid="session-window"
      data-session-id={content.kind === 'session' ? content.sessionId : undefined}
      data-shell-id={content.kind === 'shell' ? content.shellId : undefined}
      data-tab-window-id={content.kind === 'tabs' ? content.id : undefined}
      // A tab, pane or shell tile dropped on it, header too, joins a shell tile's tabs.
      data-tab-drop={content.kind === 'shell' ? dropKey({ kind: 'shell', id: content.shellId }) : undefined}
      data-state={attach}
      data-maximised={frame === undefined ? undefined : placed.maximised}
      style={placed.style}
    >
      {frame && EDGES.map((edge) => <span key={edge} className={`session-window-edge session-window-edge-${edge}`} data-edge={edge} onPointerDown={(event) => placed.startResize(event, edge)} />)}
      <WindowHead
        tabIndex={extended ? -1 : undefined}
        dragsWindow={placement === 'own-window'}
        onDoubleClick={placed.onHeaderDoubleClick}
        lead={nav && <NavButtons nav={nav} />}
        // A shell's mark: a session not yet listed has no harness to show, and a window of joined tabs no one mark.
        identity={{ kind: 'session', harness: content.kind === 'shell' ? 'shell' : undefined, shell, name, title }}
        facts={
          <>
            {nav && <NavCount nav={nav} />}
            {where !== undefined && (
              <span className="session-window-where" title={shell?.cwd ?? where}>
                {where}
              </span>
            )}
          </>
        }
      >
        {pin && (
          <IconButton
            icon={<Pin />}
            size="sm"
            aria-pressed={pin.pinned}
            aria-label={pin.pinned ? 'Unpin from the dock' : 'Pin to the dock'}
            tooltip={pin.pinned ? 'Pinned to the dock: minimised, it stays there' : 'Pin to the dock, to keep it there once minimised'}
            onClick={pin.onToggle}
          />
        )}
        {onMinimise && (
          <Button variant="ghost" size="sm" icon={<ArrowDownToLine />} onClick={onMinimise} aria-label="Minimise session window" tooltip={minimiseTip}>
            <span className="session-window-folding-label">Minimise</span>
          </Button>
        )}
        {frame && (
          <IconButton
            icon={placed.maximised ? <Minimize2 /> : <Maximize2 />}
            size="sm"
            onClick={placed.toggleMaximised}
            aria-label={placed.maximised ? 'Restore session window' : 'Maximise session window'}
            tooltip={placed.maximised ? 'Restore: back to the size it had' : 'Maximise: fill the board'}
          />
        )}
        {onPopOut && (
          <PopOutButton onClick={onPopOut} aria-label="Pop out session window">
            <span className="session-window-folding-label">Pop out</span>
          </PopOutButton>
        )}
        {onPopIn && (
          <Button size="sm" icon={<SquareArrowDownLeft />} onClick={onPopIn}>
            Back to board
          </Button>
        )}
        {menu.length > 0 && <MoreMenu entries={menu} size="sm" aria-label="More" />}
        {placement === 'board' && (
          <BackToTileButton
            from={root}
            leave={onClose}
            label="Close session window"
            // A window of joined tabs has no one tile to go back to: it closes, and its tabs' tiles stay where they are.
            tooltip={content.kind === 'tabs' ? 'Close the window; its sessions keep running on their tiles' : undefined}
          />
        )}
      </WindowHead>
      <div className="session-window-view">
        <ShownWindowCloseProvider value={closeOnBoard}>
          <SessionBody content={content} widthPlace="fullScreen" detailsCollapsed={detailsCollapsed} onDetailsCollapsed={setDetailsCollapsed} notice={notice} onAttachState={setAttach} shelves={false} />
        </ShownWindowCloseProvider>
      </div>
    </div>
  );
}
