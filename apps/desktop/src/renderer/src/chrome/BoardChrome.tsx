import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react';
import type { Agent, Board, BoardKind, Shell, Zone } from '@agent-board/daemon/protocol';
import { VIEW_KEYS } from '../../../shared/view-saver';
import { useDaemonStatus } from '../DaemonStatus';
import { isTyping } from '../keys/typing';
import { binding, isActive, pressed } from '../keys/registry';
import { useNeedsYouShows } from '../needs-you-setting';
import { boardDigit, boardsInOrder } from './boards-menu';
import { BoardsHome } from './BoardsHome';
import type { NeedsYouHere } from '../inbox/needs-you-here';
import { BoardMenu, type BoardMenuState } from './BoardMenu';
import { CreateToolbar, type CreateToolbarProps } from './CreateToolbar';
import { EmptyBoard } from './EmptyBoard';
import { NeedsYou } from './NeedsYou';
import type { PaneSide } from '../master/use-master-panel';
import { BoardSpotlight } from './BoardSpotlight';
import { BoardSettingsDialog } from './BoardSettingsDialog';
import { NewBoardDialog } from './NewBoardDialog';
import { useFlowBoardSummaries } from '../flowboard/flow-board-data';
import { afterMade, type AfterMade, type MadeBoard, type NewBoardStart } from './new-board';
import { DeleteBoardDialog } from './DeleteBoardDialog';
import { PauseBoardDialog } from './PauseBoardDialog';
import { PausedBar } from './PausedBar';
import { useBoardActions } from './board-entries';
import { useToast } from '../ui';
import { BoardsHint, useBoardsHint } from './BoardsHint';
import type { SpotlightHandle } from './Spotlight';
import { Onboarding } from '../onboarding/Onboarding';
import { onboardingState, shouldOpenOnboarding, type OnboardingState } from '../onboarding/first-run';
import { SampleBoard } from '../onboarding/SampleBoard';
import type { MinimapLook } from '../board/minimap';
import { setViewSetting, useViewSettings } from '../board/view-settings';
import { ZoneJump } from './ZoneJump';
import { ZoomControls } from './ZoomControls';
import type { ZoneSource } from './zones';

export interface BoardChromeProps extends CreateToolbarProps {
  /** Whether the board has loaded: until then only the board menu shows, with the daemon's status. */
  loaded: boolean;
  /**
   * Whether a huddle's own board is shown, zoomed into from its tile, or a flow board's flows: its own bar takes the
   * creation toolbar's place, and the main board's zones, zoom controls and welcome are not shown over it.
   */
  zoomedIn?: boolean;
  /**
   * Whether the board holds nothing at all, for the empty board's welcome: nothing, not just no zones, so the welcome
   * never sits over a note or a shell, nor peeks out from under the Add zone popover.
   */
  empty: boolean;
  /**
   * Whether the board held nothing at all when it loaded, counting sessions, which `empty` only sees once they are laid
   * out: what decides a first run.
   */
  loadedEmpty: boolean;
  zones: readonly Zone[];
  agents: readonly Agent[];
  /** The Captain's panel: whether it is open, and the Captain button's toggle. */
  /** Which side the docked pane shows, or undefined while it is shut. */
  pane: PaneSide | undefined;
  onMaster(): void;
  onNeedsYou(): void;
  /** Opens the Settings window, or brings it forward, on the pane it last showed. */
  onSettings(): void;
  /** Undefined until the board has listed them. */
  shells: readonly Shell[] | undefined;
  /** Opens Add zone in the middle of the view, on the source's tab (GitHub without one). */
  onAddZone(source?: ZoneSource): void;
  onCrewLibrary(): void;
  /** Lays the zones out in rows and gathers the loose tiles below them. */
  onArrangeBoard(): void;
  onJump(zone: Zone): void;
  /** The zone last brought into view, which the zones pill marks and keeps in view. */
  currentZone?: string;
  /** Opens the keyboard cheat sheet. */
  onKeyboardHelp(): void;
  /** Set to what opens Getting started, for what on the board needs something connected there. */
  gettingStarted: RefObject<(() => void) | null>;
  /** Getting started closed, so what is connected may have changed. */
  onGettingStartedEnd(): void;
  /** Opens the agent's session window, from the board menu's list, Needs you and the running count, wherever it is. */
  onOpenAgent(agent: Agent): void;
  onOpenShell(shell: Shell): void;
  onError(action: string): (error: unknown) => void;
  minimap: MinimapLook;
  /** Whether a drag snaps to the grid, and turns that on or off. */
  grid: boolean;
  onGrid(): void;
  /** Runs a command in a new shell tile loose on the board, and shows its window: onboarding's sign-ins. */
  onRunInShell(command: string): Promise<string | undefined>;
  /** Closes a session window, leaving its tile on the board. */
  onCloseWindow(id: string): void;
  /** The board shown, named in the board menu's island. */
  board?: Board;
  /** Every board, for the board menu's Boards section and ⌘1–9. */
  boards: readonly Board[];
  /** Every zone, of every board: ⌘K places each agent and shell on its board by them. */
  allZones: readonly Zone[];
  /** Shows another board. */
  onOpenBoard(board: Board): void;
  /** A board made from a crew prefab: that prefab's prompt box opens in its first zone, once that board is shown. */
  onStartCrew?(crew: NonNullable<AfterMade['crew']>): void;
  /** Who needs you on the board shown and on the others: the pill, its "+N elsewhere" and the Boards section's counts. */
  needs: NeedsYouHere;
}

/**
 * The app's chrome, floating over the full-bleed board: the board menu top left,
 * the creation toolbar top centre, the Needs-you pill top right, the zones bottom left, zoom and the minimap bottom
 * right. On macOS the traffic lights sit left of the board menu, and the window drags by the thin strip along the top
 * and the board menu's empty space (DecU, U2).
 */
export function BoardChrome({ board, boards, allZones, needs, onOpenBoard, onStartCrew, loaded, zoomedIn = false, empty, loadedEmpty, zones, agents, pane, onMaster, onNeedsYou, onSettings, shells, onAddZone, onCrewLibrary, onArrangeBoard, onJump, currentZone, onKeyboardHelp, gettingStarted, onGettingStartedEnd, onOpenAgent, onOpenShell, onError, minimap, grid, onGrid, onRunInShell, onCloseWindow, ...toolbar }: BoardChromeProps) {
  const status = useDaemonStatus();
  const [menu, setMenu] = useState<BoardMenuState>({ open: false });
  const onboarding = useOnboarding(loaded, loadedEmpty, onError);
  useImperativeHandle(gettingStarted, () => onboarding.reopen, [onboarding.reopen]);
  const hint = useBoardsHint(loaded, boards.length);
  /** Counts the hint's Rename this one presses: the board menu renames in its island at each. */
  const [renameAsked, setRenameAsked] = useState(0);
  const { connections, tethers, whiteboardMarks } = useViewSettings();

  const spotlight = useRef<SpotlightHandle>(null);
  const [settingsOf, setSettingsOf] = useState<Board>();
  const [deleting, setDeleting] = useState<Board>();
  const [pausing, setPausing] = useState<Board>();
  const { resume } = useBoardActions();
  /** Pause board… asks first; Resume board resumes at once. */
  const pauseOrResume = (picked: Board) => (picked.pausedAt === null ? setPausing(picked) : void resume(picked));
  /** ⌘K's Pause board… or Resume board: what its row said, and nothing if the board has since changed. */
  const pauseOrResumeAsPicked = (picked: Board, wanted: 'pause' | 'resume') => {
    if ((picked.pausedAt === null) === (wanted === 'pause')) pauseOrResume(picked);
  };
  const [home, setHome] = useState(false);
  const toasts = useToast();
  /** New board or New flow board, from the board menu, the Boards home or ⌘K: its dialog makes the board and shows it. */
  const [makingBoard, setMakingBoard] = useState<BoardKind | null>(null);
  const newBoard = () => setMakingBoard('board');
  const newFlowBoard = () => setMakingBoard('flow');
  const boardMade = (made: MadeBoard, start: NewBoardStart) => {
    setMakingBoard(null);
    const { problems, crew } = afterMade(made, start);
    problems.forEach((message, at) => toasts.show({ id: `board made ${at}`, tone: 'error', message }));
    if (crew !== undefined) onStartCrew?.(crew);
  };
  const ordered = useMemo(() => boardsInOrder(boards), [boards]);
  const flowBoardIds = useMemo(() => ordered.filter((each) => each.kind === 'flow').map((each) => each.id), [ordered]);
  const flowBoards = useFlowBoardSummaries(flowBoardIds);
  const needsYou = needs.byBoard;
  const shows = useNeedsYouShows();
  // The keys read the boards as they are when pressed, without listening again each time they change.
  const boardKeys = useRef({ ordered, board, onOpenBoard });
  boardKeys.current = { ordered, board, onOpenBoard };

  // ⌘\ opens the board menu on its search field, and closes it (⌘K is the switcher's, which opens anywhere). Never while
  // typing: in a field, a note, a dialog or a session window's terminal, the key is the text's.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('move.boardMenu', event) || isTyping(event)) return;
      if ((event.target as Element | null)?.closest?.('.xterm')) return;
      event.preventDefault();
      setMenu((current) => (current.open ? { open: false } : { open: true, at: 'search', asked: event.timeStamp }));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ⌘⇧B opens the Boards home, and closes it; ⌘1–9 show the nth board.
  // Never while typing, nor in a terminal, a session window or an expanded tile, where ⌘1–9 pick a tab (and a pop-up
  // that took one has already said so, with preventDefault).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isTyping(event)) return;
      if ((event.target as Element | null)?.closest?.('.xterm, .session-window, .expanded-tile')) return;
      if (pressed('move.allBoards', event)) {
        event.preventDefault();
        setMenu({ open: false });
        setHome((open) => !open);
        return;
      }
      if (!isActive(binding('move.board'))) return;
      const { ordered: now, board: shown, onOpenBoard: open } = boardKeys.current;
      const picked = boardDigit(now, event);
      if (picked === undefined) return;
      event.preventDefault();
      if (picked.id !== shown?.id) open(picked);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <div className="window-drag-strip" aria-hidden />
      <div className="window-drag-corner" aria-hidden />
      <BoardMenu
        menu={menu}
        onMenu={setMenu}
        status={status}
        board={board}
        boards={ordered}
        needsYou={needsYou}
        onOpenBoard={onOpenBoard}
        zones={loaded ? zones : undefined}
        agents={agents}
        shells={shells}
        onJump={onJump}
        onAddZone={() => onAddZone()}
        onCrewLibrary={onCrewLibrary}
        onArrangeBoard={onArrangeBoard}
        onOpenAgent={onOpenAgent}
        onOpenShell={onOpenShell}
        onGettingStarted={onboarding.state?.showInMenu ? onboarding.reopen : undefined}
        onFind={() => spotlight.current?.open()}
        onSettings={onSettings}
        onBoardSettings={setSettingsOf}
        onPauseBoard={pauseOrResume}
        onDeleteBoard={setDeleting}
        onNewBoard={newBoard}
        onNewFlowBoard={newFlowBoard}
        flowBoards={flowBoards}
        onBoardsHome={() => setHome(true)}
        pulse={hint.shown}
        renameAsked={renameAsked}
      />
      {loaded && hint.shown && !onboarding.open && (
        <BoardsHint onRename={() => setRenameAsked((count) => count + 1)} onShowMe={() => setMenu({ open: true })} onDismiss={hint.dismiss} />
      )}
      {home && (
        <BoardsHome
          boards={ordered}
          current={board}
          counts={needsYou}
          agents={agents}
          shells={shells ?? NO_SHELLS}
          zones={allZones}
          shows={shows}
          onOpen={(picked) => {
            setHome(false);
            if (picked.id !== board?.id) onOpenBoard(picked);
          }}
          onSettings={setSettingsOf}
          onPause={pauseOrResume}
          onDelete={setDeleting}
          onNew={() => {
            setHome(false);
            newBoard();
          }}
          onNewFlow={() => {
            setHome(false);
            newFlowBoard();
          }}
          flowBoards={flowBoards}
          onClose={() => setHome(false)}
        />
      )}
      {pausing !== undefined && <PauseBoardDialog board={boards.find((each) => each.id === pausing.id) ?? pausing} onClose={() => setPausing(undefined)} />}
      {deleting !== undefined && (
        <DeleteBoardDialog
          board={boards.find((each) => each.id === deleting.id) ?? deleting}
          boards={ordered}
          agents={agents}
          shells={shells ?? []}
          zones={allZones}
          onClose={() => setDeleting(undefined)}
        />
      )}
      {makingBoard !== null && <NewBoardDialog kind={makingBoard} boards={ordered} onMade={boardMade} onClose={() => setMakingBoard(null)} />}
      {settingsOf !== undefined && <BoardSettingsDialog board={boards.find((each) => each.id === settingsOf.id) ?? settingsOf} onClose={() => setSettingsOf(undefined)} />}
      {loaded && <BoardSpotlight ref={spotlight} agents={agents} shells={shells} zones={allZones} board={board} boards={ordered} onOpenBoard={onOpenBoard} onNewBoard={newBoard} onPauseBoard={pauseOrResumeAsPicked} />}
      {loaded && (
        <>
          {!zoomedIn && <CreateToolbar {...toolbar} />}
          {board !== undefined && board.pausedAt !== null && <PausedBar board={board} agents={agents} onResume={resume} />}
          <NeedsYou agents={agents} needs={needs} onOpen={onOpenAgent} onOpenBoard={onOpenBoard} onSettings={onSettings} onMaster={onMaster} onNeedsYou={onNeedsYou} pane={pane} />
          {!zoomedIn && (
            <>
              <ZoneJump zones={zones} current={currentZone} onJump={onJump} onKeyboardHelp={onKeyboardHelp} />
              <ZoomControls look={minimap} grid={grid} onGrid={onGrid} connections={connections} onConnections={(value) => setViewSetting('connections', value)} tethers={tethers} onTethers={(on) => setViewSetting('tethers', on)} marks={whiteboardMarks} onMarks={(on) => setViewSetting('whiteboardMarks', on)} />
            </>
          )}
          {empty && !zoomedIn && !onboarding.open && <EmptyBoard onAddZone={onAddZone} onTool={toolbar.onTool} />}
          {onboarding.open && onboarding.state !== undefined && (
            <Onboarding
              showInMenu={onboarding.state.showInMenu}
              onShowInMenu={(showInMenu) => onboarding.save({ ...onboarding.state!, showInMenu })}
              onSignIn={onRunInShell}
              onSignedIn={onCloseWindow}
              onOpenLink={(url) => void window.agentBoard.trackers.openLink(url).catch(onError('open the link'))}
              onEnd={(end) => {
                onboarding.end();
                onGettingStartedEnd();
                if (end === 'zone') onAddZone();
                if (end === 'sample') onboarding.setSample(true);
              }}
            />
          )}
          {onboarding.sample && <SampleBoard onLeave={() => onboarding.setSample(false)} />}
        </>
      )}
    </>
  );
}

/** No shells, while the board has not listed them. */
const NO_SHELLS: readonly Shell[] = [];

/** Whether this window may open onboarding by itself: not when the main process says no (`?onboarding=off`, for tests). */
const ONBOARDING_ALLOWED = new URLSearchParams(window.location.search).get('onboarding') !== 'off';

/**
 * Onboarding's state: opened by itself on a first run (an empty board that never finished it) once the board has
 * loaded, reopened from Help › Getting started, and what the Finish step saved.
 */
function useOnboarding(loaded: boolean, empty: boolean, onError: (action: string) => (error: unknown) => void) {
  const [state, setState] = useState<OnboardingState>();
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState(false);

  // Once, when the board has loaded: whether it is empty is only asked then, so emptying it later opens nothing.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!loaded || asked) return;
    setAsked(true);
    window.agentBoard.view.get(VIEW_KEYS.onboarding).then(
      (saved) => {
        setState(onboardingState(saved));
        if (ONBOARDING_ALLOWED && shouldOpenOnboarding(saved, empty)) setOpen(true);
      },
      (error: unknown) => {
        setState(onboardingState(null));
        onError('read whether onboarding was done')(error);
      },
    );
  }, [loaded, asked, empty, onError]);

  const save = useCallback(
    (next: OnboardingState) => {
      setState(next);
      window.agentBoard.view.set(VIEW_KEYS.onboarding, next).catch(onError('save onboarding'));
    },
    [onError],
  );

  const reopen = useCallback(() => {
    setSample(false);
    setOpen(true);
  }, []);
  useEffect(() => window.agentBoard.setup.onGettingStarted(reopen), [reopen]);

  return {
    state,
    open: open && state !== undefined,
    sample,
    setSample,
    save,
    reopen,
    /** Finished or skipped: it doesn't open by itself again. */
    end: () => {
      setOpen(false);
      save({ ...(state ?? onboardingState(null)), finished: true });
    },
  };
}
