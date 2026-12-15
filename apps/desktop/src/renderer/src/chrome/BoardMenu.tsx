import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { MAX_BOARD_NAME, type Agent, type Board, type Shell, type Zone } from '@agent-board/daemon/protocol';
import { ChevronDown, LayoutDashboard, LifeBuoy, Menu as MenuIcon, Pause, Plus, Search, Settings as SettingsIcon, LibraryBig } from 'lucide-react';
import { DaemonStatus, type DaemonStatusValue } from '../DaemonStatus';
import { useSimplified } from '../design';
import { binding, chordText, isActive, keyText } from '../keys/registry';
import { Sessions } from '../Sessions';
import { Button, EditableName, EmptyState, Input, Island, IslandSeparator, Kbd, PanelRow, Popover, Section, Tag, ToolButton, Tooltip, useRenaming } from '../ui';
import { useNowForSince } from '../inbox/use-now';
import { pausedPill } from './board-pause';
import { BrandMark } from './BrandMark';
import { useMenuSectionOpen } from './board-menu-fold';
import { QuickSettings } from './QuickSettings';
import { BoardDot } from './BoardDot';
import { BoardsSection } from './BoardsSection';
import { useBoardActions } from './board-entries';
import { repoName } from './boards-menu';
import type { FlowBoardSummary } from '../flowboard/flow-board-data';

/** The board menu's search box: its label and placeholder, which the gallery draws too. */
export const BOARD_MENU_SEARCH = 'Search boards, zones, agents';

/** Whether the board menu is open, and whether it put the focus in its search field as it opened. */
export type BoardMenuState = { open: false } | { open: true; at?: 'search'; asked?: number };

/** Settings…'s key: the app menu's, which only macOS has. */
const SETTINGS_KEY = navigator.platform.startsWith('Mac') ? chordText({ mod: 'command', key: ',' }) : undefined;

export interface BoardMenuProps {
  menu: BoardMenuState;
  onMenu(menu: BoardMenuState): void;
  status: DaemonStatusValue;
  /** The board shown, named after the logo; undefined until the boards are listed. */
  board?: Board;
  /** Every board, in the user's order. */
  boards: readonly Board[];
  /** How many agents need you on each board, by id. */
  needsYou: ReadonlyMap<string, number>;
  /** Shows another board. */
  onOpenBoard(board: Board): void;
  /** Undefined until the board has loaded them. */
  zones: readonly Zone[] | undefined;
  agents: readonly Agent[];
  shells: readonly Shell[] | undefined;
  /** Brings the zone into view. */
  onJump(zone: Zone): void;
  /** Opens Add zone, in the middle of the view. */
  onAddZone(): void;
  /** Lays the zones out in rows and gathers the loose tiles below them. */
  onArrangeBoard(): void;
  /** Opens the crew library. */
  onCrewLibrary(): void;
  onOpenAgent(agent: Agent): void;
  onOpenShell(shell: Shell): void;
  /** Reopens onboarding; the Help section's Getting started row shows only while it is set. */
  onGettingStarted?(): void;
  /** Opens the ⌘K switcher. */
  onFind(): void;
  /** Opens the Settings window. */
  onSettings(): void;
  /** Opens a board's settings. */
  onBoardSettings(board: Board): void;
  /** Asks to pause a board, or resumes a paused one. */
  onPauseBoard(board: Board): void;
  /** Asks to delete a board. */
  onDeleteBoard(board: Board): void;
  /** Makes a new board, shows it, and opens its settings. */
  onNewBoard(): void;
  /** Makes a new flow board and shows it. */
  onNewFlowBoard(): void;
  /** Each flow board's flows and what waits at its Your OK, by id. */
  flowBoards?: ReadonlyMap<string, FlowBoardSummary>;
  /** Opens the Boards home, with every board; the app's mark opens it too. */
  onBoardsHome(): void;
  /** The board's name pulses softly, once: the one-time hint that there can be more than one board is up. */
  pulse?: boolean;
  /** Renames the board in the island each time it changes: the hint's Rename this one. */
  renameAsked?: number;
}

/**
 * The board menu, the top-left island (chrome C): the app's mark, the board shown (its colour, name and default repo),
 * which opens the menu too, the daemon's status, and a
 * panel with the zones, the agents and shells, and a Settings… row that opens the Settings window. Its search field
 * (⌘\ opens the menu on it) narrows the zones and agents by name; Find opens the ⌘K switcher.
 */
export function BoardMenu({ menu, onMenu, status, board, boards, needsYou, onOpenBoard, zones, agents, shells, onJump, onAddZone, onArrangeBoard, onCrewLibrary, onOpenAgent, onOpenShell, onGettingStarted, onFind, onSettings, onBoardSettings, onPauseBoard, onDeleteBoard, onNewBoard, onNewFlowBoard, flowBoards, onBoardsHome, pulse = false, renameAsked = 0 }: BoardMenuProps) {
  const [filter, setFilter] = useState('');
  // A rename that fails says so in a toast, as mute and reorder do; the name's tooltip still has it too.
  const { rename, mute, reorder } = useBoardActions();
  const islandRenaming = useRenaming(board?.name ?? '', (name) => (board === undefined ? undefined : rename(board, name)));
  const startRenaming = useRef(islandRenaming.start);
  startRenaming.current = islandRenaming.start;
  useEffect(() => {
    if (renameAsked > 0) startRenaming.current();
  }, [renameAsked]);
  const search = useRef<HTMLInputElement>(null);
  const simplified = useSimplified();
  const [zonesOpen, setZonesOpen] = useMenuSectionOpen('zones');
  const [sessionsOpen, setSessionsOpen] = useMenuSectionOpen('sessions');
  const [helpOpen, setHelpOpen] = useMenuSectionOpen('help');
  const at = menu.open ? menu.at : undefined;
  /** When it was last asked to focus there: asked again while open, it focuses again. */
  const asked = menu.open ? menu.asked : undefined;

  // Once the panel has mounted, the focus goes to the search field if it was opened for it.
  useEffect(() => {
    if (at === undefined) return;
    const frame = requestAnimationFrame(() => search.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [at, asked]);

  const close = () => onMenu({ open: false });
  /**
   * Set as a row closes the menu to open something that takes the focus itself, as Add zone and New board do.
   * Closed, the menu gives the focus back to its button a task later; that would take it out of Add zone, and wake the
   * button's tooltip over Add zone, where it would take the first Escape.
   */
  const handedOn = useRef(false);
  const closeHandingOn = () => {
    handedOn.current = true;
    close();
  };
  const wanted = filter.trim().toLowerCase();
  const shownZones = zones?.filter((zone) => zone.name.toLowerCase().includes(wanted));
  // A search opens Zones while it has matches; that is for the search only, so a click on the heading then does nothing.
  const zonesForcedOpen = wanted !== '' && shownZones !== undefined && shownZones.length > 0;
  const panel = (
    <div className="board-menu-panel">
      <div className="board-menu-search">
        <Input
          ref={search}
          size="sm"
          type="search"
          aria-label={BOARD_MENU_SEARCH}
          placeholder={BOARD_MENU_SEARCH}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      <div className="board-menu-sections">
        <BoardsSection
          boards={boards}
          current={board}
          search={filter}
          counts={needsYou}
          flowBoards={flowBoards}
          onOpen={(picked) => {
            close();
            if (picked.id !== board?.id) onOpenBoard(picked);
          }}
          onRename={rename}
          onMute={mute}
          onPause={(picked) => {
            close();
            onPauseBoard(picked);
          }}
          onReorder={reorder}
          onSettings={(shown) => {
            close();
            onBoardSettings(shown);
          }}
          onDelete={(picked) => {
            close();
            onDeleteBoard(picked);
          }}
          onNew={() => {
            closeHandingOn();
            onNewBoard();
          }}
          onNewFlow={() => {
            closeHandingOn();
            onNewFlowBoard();
          }}
          onAllBoards={() => {
            close();
            onBoardsHome();
          }}
        />
        {board?.kind !== 'flow' && (
          <Section
            label="Zones"
            meta={zones === undefined ? undefined : zones.length === 0 ? 'None' : String(zones.length)}
            open={zonesForcedOpen || zonesOpen}
            onOpenChange={(next) => !zonesForcedOpen && setZonesOpen(next)}
          >
            {shownZones !== undefined && shownZones.length > 0 ? (
              <ul className="board-menu-list">
                {shownZones.map((zone) => {
                  const count = agents.filter((agent) => agent.zoneId === zone.id).length;
                  return (
                    <li key={zone.id}>
                      <Tooltip content="Show it on the board">
                        <PanelRow
                          as="button"
                          mark={<span className="board-menu-swatch" style={{ '--zone-color': zone.color } as CSSProperties} aria-hidden />}
                          name={zone.name}
                          end={count === 1 ? '1 agent' : `${count} agents`}
                          quietEnd
                          onClick={() => {
                            close();
                            onJump(zone);
                          }}
                        />
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState framed={false} title={zones?.length ? 'No zones match' : 'No zones yet'} />
            )}
            <div className="board-menu-actions">
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus />}
                onClick={() => {
                  closeHandingOn();
                  onAddZone();
                }}
              >
                Add a zone
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<LayoutDashboard />}
                disabled={zones === undefined}
                tooltip={`Zones in rows, loose tiles below; nothing inside a zone moves${isActive(binding('edit.arrangeBoard')) ? `  ${keyText('edit.arrangeBoard')}` : ''}`}
                onClick={() => {
                  close();
                  onArrangeBoard();
                }}
              >
                Arrange the board
              </Button>
            </div>
          </Section>
        )}
        <Sessions agents={agents} shells={shells} filter={filter} open={wanted !== '' || sessionsOpen} onOpenChange={(next) => wanted === '' && setSessionsOpen(next)} onPicked={close} onOpenAgent={onOpenAgent} onOpenShell={onOpenShell} />
        <div className="board-menu-actions board-menu-crews">
          <Button
              size="sm"
              variant="ghost"
              icon={<LibraryBig />}
              onClick={() => {
                close();
                onCrewLibrary();
              }}
            >
              Crew library
            </Button>
        </div>
        {onGettingStarted !== undefined && (
          <Section label="Help" open={helpOpen} onOpenChange={setHelpOpen}>
            <div className="board-menu-actions">
              <Button
                size="sm"
                variant="ghost"
                icon={<LifeBuoy />}
                onClick={() => {
                  close();
                  onGettingStarted();
                }}
              >
                Getting started
              </Button>
            </div>
          </Section>
        )}
        <QuickSettings />
        <div className="board-menu-actions board-menu-settings">
          <Button
            size="sm"
            variant="ghost"
            icon={<SettingsIcon />}
            onClick={() => {
              close();
              onSettings();
            }}
          >
            Settings…{SETTINGS_KEY !== undefined && <Kbd>{SETTINGS_KEY}</Kbd>}
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <Island className="board-menu island-top-left" data-testid="board-menu" data-tour="board-menu" data-drag-region>
      <Popover
        open={menu.open}
        onOpenChange={(open) => onMenu({ open })}
        aria-label="Board menu"
        content={panel}
        className="board-menu-popover"
        // A press on something on the board leaves the menu open until it is let go, so it can be dragged onto a
        // board's row to move it there.
        onInteractOutside={(event) => {
          if (!(event.target instanceof Element) || event.target.closest('.react-flow__node') === null) return;
          event.preventDefault();
          if (event.type.endsWith('pointerDownOutside')) window.addEventListener('pointerup', () => setTimeout(() => onMenu({ open: false })), { once: true });
        }}
        onCloseAutoFocus={(event) => {
          if (handedOn.current) event.preventDefault();
          handedOn.current = false;
        }}
      >
        <ToolButton size="sm" icon={<MenuIcon />} label="Board menu" hint={`Boards, zones, agents and settings  ${keyText('move.boardMenu')}`} />
      </Popover>
      <button type="button" className="board-menu-logo-button" aria-label="All boards" title={`All boards  ${keyText('move.allBoards')}`} onClick={onBoardsHome}>
        <BrandMark className="board-menu-logo" />
      </button>
      {board !== undefined && islandRenaming.editing && (
        <span className="board-menu-board board-menu-board-renaming">
          <BoardDot board={board} />
          <EditableName value={board.name} renaming={islandRenaming} label="Board name" maxLength={MAX_BOARD_NAME} />
        </span>
      )}
      {board !== undefined && !islandRenaming.editing && (
        <Button
          size="sm"
          variant="ghost"
          className="board-menu-board"
          data-pulse={pulse || undefined}
          aria-label={`Board: ${board.name}`}
          aria-haspopup="dialog"
          aria-expanded={menu.open}
          trailingIcon={<ChevronDown aria-hidden />}
          tooltip={islandRenaming.problem ?? 'Boards, zones and settings. Double-click to rename the board'}
          // A double-click renames: its second click neither opens nor closes the menu.
          onClick={(event) => event.detail < 2 && onMenu(menu.open ? { open: false } : { open: true })}
          onDoubleClick={() => {
            close();
            islandRenaming.start();
          }}
        >
          <BoardDot board={board} />
          <span className="board-menu-title">{board.name}</span>
        </Button>
      )}
      <PausedPill board={board} />
      {board?.defaultRepo != null && (
        <span className="board-menu-repo" title={board.defaultRepo}>
          {repoName(board.defaultRepo)}
        </span>
      )}
      <DaemonStatus status={status} />
      <IslandSeparator />
      <Button
        size="sm"
        variant="ghost"
        className="board-menu-find"
        icon={<Search />}
        aria-label="Find"
        tooltip={simplified ? <>Jump to a session, zone or setting <Kbd>{keyText('move.spotlight')}</Kbd></> : 'Jump to a session, zone or setting'}
        onClick={onFind}
      >
        {/* The Simplified design's magnifier alone: its key is in the tooltip. */}
        {!simplified && <Kbd>{keyText('move.spotlight')}</Kbd>}
      </Button>
    </Island>
  );
}

/** The top bar's Paused pill, after the board's name while the board is paused; its tooltip says since when. */
export function PausedPill({ board }: { board: Board | undefined }) {
  const now = useNowForSince(board?.pausedAt ?? '');
  const pill = pausedPill(board, now);
  if (pill === undefined) return null;
  return (
    <Tooltip content={pill.tooltip} side="bottom">
      <Tag className="board-menu-paused-pill" data-testid="board-paused-pill">
        <Pause aria-hidden />
        {pill.label}
      </Tag>
    </Tooltip>
  );
}
