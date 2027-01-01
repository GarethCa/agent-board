import { Fragment, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type Ref } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { pullRequestOfUrl, type Agent, type Board, type BoardItem, type ChatSearchResult, type OpenPullRequest, type Shell, type Zone } from '@agent-board/daemon/protocol';
import { BookOpen, CircleDot, FileText, GitPullRequest, Globe, Link, MessageCircleDashed, MessageSquareText, Pause, Play, Plus, Presentation, Search, Settings, LibraryBig, ListFilter, Shapes, StickyNote, type LucideIcon } from 'lucide-react';
import { CrewFaces } from '../crews/icons';
import { BoardDot } from './BoardDot';
import { usePrefabs } from '../crews/prefab-store';
import { usePrefabDrafts } from '../crews/prefab-drafts';
import { appKeysReach } from '../board/board-shortcuts';
import { HarnessMark } from '../board/HarnessMark';
import { agentTitle, shellTitle } from '../board/use-board-windows';
import { openParkThought } from '../keys/park-thought';
import { keysText, keyText, pressed } from '../keys/registry';
import { agentPill, stateLabel, TILE_STATE_LABELS } from '../states';
import { useNeedsYouShows } from '../needs-you-setting';
import { Kbd, StatusPill, Tag, useToast } from '../ui';
import type { Surface } from '@agent-board/daemon/window-layout';
import type { WindowTarget } from '../../../preload/api';
import { errorMessage, ipcErrorMessage } from '../../../shared/errors';
import { useReviews } from '../review/ReviewsProvider';
import { reviewedPullRequests } from '../review/reviews';
import {
  ACTIONS_GROUP,
  CREWS_GROUP,
  NEEDS_YOU_GROUP,
  newAgentLeads,
  parseFilters,
  pullRequestsNote,
  RECENT_GROUP,
  SETTINGS_GROUP,
  sideBySide,
  spotlightGroups,
  spotlightStep,
  stillFound,
  type BoardSubject,
  type SpotlightAction,
  type SpotlightGroup,
  type SpotlightRow,
  type SpotlightStep,
  type SpotlightSubject,
} from './spotlight-results';
import { recordPick, usePicks } from './spotlight-picks';
import { requestChatJump } from '../session/chat-jump';

/**
 * Where ⌘K was pressed, as the window it opens in reads it: what ↵ does there, and the session that view shows already.
 * `context` is the window's own, handed back with each pick.
 */
export interface SpotlightPlace<C> {
  context: C;
  /**
   * What ↵ does with a session, staying where ⌘K was pressed; ⇧↵ goes to the other side (`enterAsks`). `show`: on the
   * board, it shows its tile. `switch`: in a view, that view switches to it. `open`: in a view that can't show another
   * session (an expanded tile, a tab window), its own view opens.
   */
  mode: 'show' | 'switch' | 'open';
  /** The row key of the session the view shows already (`agent:<session id>`, `shell:<id>`): picking it only closes. */
  current?: string;
  /** Whether ⌘↵ opens the surface beside something here, rather than as ↵ does; with none, every surface does. */
  opensBeside?(surface: Surface): boolean;
}

/**
 * What a pick asks for: `board`, the session's tile on the board; `view`, its chat or terminal, and anything else as a
 * pick of it always goes; `beside`, a pane of its own beside what is open.
 */
export type PickAsks = 'board' | 'view' | 'beside';

/** What a click holds, for `enterAsks`: it picks as ↵ alone does. */
const NO_KEYS = { metaKey: false, ctrlKey: false, shiftKey: false };

/** The key of the "New agent named …" row, among the rows' keys as ↑↓ move through them. */
const NEW_AGENT_KEY = 'new-agent';

/** The icons of the kinds of item ⌘K finds most, by what each is; any other kind's is the shapes'. */
const ITEM_ICONS: Partial<Record<BoardItem['kind'], LucideIcon>> = { sticky: StickyNote, document: FileText, plan: FileText, link: Link, issue: CircleDot };

/** An item row's icon: its kind's. */
function ItemIcon({ kind }: { kind: BoardItem['kind'] }) {
  const Icon = ITEM_ICONS[kind] ?? Shapes;
  return <Icon />;
}

/** Opens the switcher from a control, such as the board menu's Find, as ⌘K does. */
export interface SpotlightHandle {
  open(): void;
}

export interface SpotlightProps<C> {
  ref?: Ref<SpotlightHandle>;
  agents: readonly Agent[];
  /** Undefined until they are listed. */
  shells: readonly Shell[] | undefined;
  zones: readonly Zone[];
  /** The items on huddles' own boards, found once something is typed; the other windows have none. */
  huddleItems?: readonly BoardItem[];
  /** Where ⌘K was pressed: `at`, the element it was pressed in (the page's host, for a web tab's page). */
  placeOf(at: Element | null): SpotlightPlace<C>;
  /**
   * Does what the keys ask of the subject (`enterAsks`). False (now, or once it has asked the main process) if it showed
   * nothing here, and the focus goes back. A setting is the switcher's own to open, from every window.
   */
  onPick(context: C, subject: BoardSubject, asks: PickAsks): boolean | Promise<boolean>;
  /** The session the view shows already was picked: the switcher only closes, and the board goes to its tile. */
  onPickCurrent(subject: BoardSubject): void;
  /** Whether a new agent can start from here: "New agent named …" is offered only then. */
  canStartAgent: boolean;
  onNewAgent(context: C, name: string): void;
  /** Opens the prompt box of a crew from the prefab named, or with none, the crew library; with `describe`, Describe a crew. */
  onCrew(context: C, prefab: string | null, describe?: boolean): void;
  /**
   * Every board, in the user's order, with the one shown (`board`): its zones are `zones`, every board's. Set, ⌘K finds
   * the boards and every board's sessions, zones and items, the board shown's first; the other windows leave it out.
   */
  boards?: readonly Board[];
  board?: Board;
  /** Shows the board picked. */
  onBoard?(board: Board): void;
  /** Makes a new board, as the board menu's New board does. */
  onNewBoard?(): void;
  /** Makes a whiteboard and puts it on the board shown. */
  onNewWhiteboard?(): void;
  /** Asks to pause the board shown, or resumes it, as its ⋯ menu's Pause board… or Resume board does: the row picked says which. */
  onPauseBoard?(board: Board, wanted: 'pause' | 'resume'): void;
}

interface Opened<C> {
  place: SpotlightPlace<C>;
  /** Gives the focus back to what had it as it opened: a terminal, a field, a tile, a web tab's page. */
  restore(): void;
}

/** The row key of a window's session, as `SpotlightRow.key` has it; undefined for a tab window. */
export const rowKeyOf = ({ kind, id }: WindowTarget): string | undefined => (kind === 'session' ? `agent:${id}` : kind === 'shell' ? `shell:${id}` : undefined);

/** The session window a session row shows; undefined for a zone. */
export const windowTargetOf = (subject: SpotlightSubject): WindowTarget | undefined =>
  subject.kind === 'agent'
    ? { kind: 'session', id: subject.agent.sessionId, title: agentTitle(subject.agent) }
    : subject.kind === 'shell'
      ? { kind: 'shell', id: subject.shell.id, title: shellTitle(subject.shell) }
      : undefined;

/**
 * What picking `row` counts under in the picks that lift a row among matches as good (`recordPick`): its session's
 * row key, so the session rises wherever it is listed. Undefined for the view already shown
 * (`current`), which picking only closes.
 */
export function pickedKey(row: SpotlightRow, current: string | undefined): string | undefined {
  const target = windowTargetOf(row.subject);
  const key = (target && rowKeyOf(target)) ?? row.key;
  return key === current ? undefined : key;
}

/** Whether the subject has two sides, a tile on the board and a view of its own: an agent or a shell. */
const hasTile = (subject: SpotlightSubject): boolean => subject.kind === 'agent' || subject.kind === 'shell';

/** What of a row its keys go by: what it is about, and whether it is on another board. */
type PickedRow = Pick<SpotlightRow, 'subject' | 'board'>;

/**
 * Whether ⌘↵ opens the row beside what is open: a session, a pull request or a page, where the place has one to be
 * beside. Not a session picked on the board, whose view it opens there, nor from a view a row of another board, which
 * switches to that board, away from what it would be beside.
 */
export function opensBeside({ subject, board }: PickedRow, place: SpotlightPlace<unknown> | undefined): boolean {
  const surface = surfaceOfSubject(subject);
  if (place?.mode === 'show' ? hasTile(subject) : board !== undefined) return false;
  return surface !== undefined && (place?.opensBeside?.(surface) ?? true);
}

/**
 * What ↵ on a row asks for, by the keys held with it. ↵ stays on the side ⌘K was pressed on: the board shows a session's
 * tile, a view shows its chat or terminal. ⇧↵ goes to the other side. ⌘↵ opens the row beside what is open where it can,
 * and its view elsewhere. What has no tile opens the same way with ↵ and ⇧↵. A click asks what ↵ alone does.
 */
export function enterAsks(row: PickedRow, place: SpotlightPlace<unknown> | undefined, keys: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>): PickAsks {
  if (keys.metaKey || keys.ctrlKey) return opensBeside(row, place) ? 'beside' : 'view';
  if (!hasTile(row.subject)) return 'view';
  return (place?.mode === 'show') === keys.shiftKey ? 'view' : 'board';
}

/** What each key does with the row, in a word or two: ↵, ⇧↵ where it does something else, and whether ⌘↵ opens it beside. */
export interface RowHints {
  enter: string;
  shift?: string;
  beside: boolean;
}

/** The hints of the row picked, or of none, at `place`: what the field's pill and the foot say. */
export function rowHints(row: PickedRow | undefined, place: SpotlightPlace<unknown> | undefined): RowHints {
  const beside = row !== undefined && opensBeside(row, place);
  const enter = place?.mode === 'show' ? 'show on board' : place?.mode === 'open' ? 'open' : 'switch';
  switch (row?.subject.kind) {
    case 'agent':
    case 'shell':
      return { enter, shift: place?.mode === 'show' ? 'open' : 'show on board', beside };
    case 'zone':
    case 'item':
      return { enter: 'show on board', beside };
    case 'filter':
      return { enter: 'filter', beside };
    case 'pr':
    case 'web':
    case 'document':
    case 'crew':
    case 'setting':
      return { enter: 'open', beside };
    default:
      return { enter, beside };
  }
}

/** A hint as the pill has it with another beside it: short, for the field's placeholder to stay whole. */
const shortHint = (hint: string): string => (hint === 'show on board' ? 'show' : hint);

/** What a row opens as a tab of a window: a session shown there, a document's, pull request's or web tab; undefined for anything else. */
export function surfaceOfSubject(subject: SpotlightSubject): Surface | undefined {
  switch (subject.kind) {
    case 'agent':
      return { kind: 'session', target: { kind: 'agent', id: subject.agent.sessionId } };
    case 'shell':
      return { kind: 'session', target: { kind: 'shell', id: subject.shell.id } };
    case 'document':
      return subject.surface;
    case 'pr':
      return { kind: 'pr', repo: subject.pr.repo, number: subject.pr.number };
    case 'web':
      return { kind: 'web', id: crypto.randomUUID(), url: subject.url };
    default:
      return undefined;
  }
}

/**
 * How to give the focus back to what had it at `at`. A web tab's (or a plan's) page is another web contents, so the
 * window's own focus is on its body: the page is asked to take the keyboard again.
 */
export function focusKeeper(at: Element | null): () => void {
  const page = at?.closest('[data-web-tab]')?.getAttribute('data-web-tab');
  if (page != null) return () => void window.agentBoard.webTabs.focus(page).catch(() => {});
  const element = at instanceof HTMLElement ? at : null;
  return () => {
    if (element?.isConnected) element.focus();
  };
}

/** Each action row's icon. */
const ACTION_ICONS: Record<SpotlightAction, LucideIcon> = { newBoard: Plus, parkThought: MessageCircleDashed, newWhiteboard: Presentation, pauseBoard: Pause, resumeBoard: Play };

/**
 * ⌘K, a Spotlight-style switcher over any window of the app: a search field over the sessions and
 * zones, grouped before anything is typed and ranked once something is, live as they change, with the settings that
 * match under them; a setting picked opens the Settings window at its section. It opens wherever the
 * focus is, a terminal or a web tab's page too, and Esc gives the focus back where it was. ↵ stays on the side it was
 * pressed on, the board or a view, and ⇧↵ goes to the other (`enterAsks`); how is the window's: the board's shows the
 * tile or switches the view in focus (`BoardSpotlight`), a popped-out window switches its session (`PopOutSpotlight`).
 */
export function Spotlight<C>({ ref, agents, shells, zones, huddleItems, placeOf, onPick, onPickCurrent, canStartAgent, onNewAgent, onCrew, boards, board, onBoard, onNewBoard, onNewWhiteboard, onPauseBoard }: SpotlightProps<C>) {
  const prefabs = usePrefabs();
  const waiting = usePrefabDrafts().drafts;
  const drafts = useMemo(() => waiting.map((draft) => ({ id: draft.id, name: draft.prefab.name, drafter: draft.drafter.name })), [waiting]);
  const [opened, setOpened] = useState<Opened<C>>();
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string>();
  const listId = useId();

  /** Opens it over `at` (what has the focus, or the web tab's page a key came from). */
  const openRef = useRef<(at: Element | null) => void>(() => {});
  openRef.current = (at) => {
    setQuery('');
    setActiveKey(undefined);
    setOpened({ place: placeOf(at), restore: focusKeeper(at) });
  };
  useImperativeHandle(ref, () => ({ open: () => openRef.current(document.activeElement) }), []);

  // Before the terminal and the board's keys, wherever the focus is. Pressed again while open, it closes.
  const openedRef = useRef(opened);
  openedRef.current = opened;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!pressed('move.spotlight', event)) return;
      const opened = openedRef.current;
      // Another dialog or menu keeps its keys; a view an agent is open in (a pop-up, a session window), a dialog too, is one it opens from.
      if (opened === undefined && !appKeysReach(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      if (opened !== undefined) dismiss(opened);
      // A key handed over from a web tab's page is dispatched on the page's host; any other is the focus's.
      else openRef.current(event.target instanceof Element ? event.target : document.activeElement);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const shows = useNeedsYouShows();
  const { openPullRequests, searchFailed, pastedPullRequest } = usePullRequestsFound(opened !== undefined, query);
  // Under pr:, why the open pull requests couldn't be read; they are asked for again the next time ⌘K opens.
  const note = pullRequestsNote(query, searchFailed);
  const rounds = useReviews();
  const reviewed = useMemo(() => reviewedPullRequests(rounds, agents), [rounds, agents]);
  const picks = usePicks();
  const chats = useChatsFound(opened !== undefined, query);
  const groups = useMemo(
    () =>
      spotlightGroups(query, { agents, shells: shells ?? [], zones, shows, canStartAgent, prefabs, drafts, huddleItems, openPullRequests, pastedPullRequest, reviewed, boards, board: board?.id, picks, chats }),
    [query, agents, shells, zones, shows, canStartAgent, prefabs, drafts, huddleItems, openPullRequests, pastedPullRequest, reviewed, boards, board, picks, chats],
  );
  // Which of a chat row's messages shows, stepped through with ⇥: the first until then, and again once the query changes.
  const [hitShown, setHitShown] = useState<{ key: string; query: string; at: number }>();
  const shownHit = (row: SpotlightRow) => (row.hits !== undefined && hitShown?.key === row.key && hitShown.query === query ? hitShown.at : 0);
  const withHit = (row: SpotlightRow): SpotlightRow => (row.hits === undefined ? row : { ...row, snippet: row.hits[shownHit(row) % row.hits.length] });
  const rows = groups.flatMap((group) => group.rows);
  const place = opened?.place;
  const newName = query.trim();
  // Offered whenever no session or zone matches, settings and actions or not: first, so ↵ still starts it.
  const offerNew = newName !== '' && canStartAgent && groups.every((group) => group.label === SETTINGS_GROUP || group.label === ACTIONS_GROUP || group.label === CREWS_GROUP);
  const newLeads = newAgentLeads(groups);
  const keys = [...(offerNew && newLeads ? [NEW_AGENT_KEY] : []), ...rows.map((row) => row.key), ...(offerNew && !newLeads ? [NEW_AGENT_KEY] : [])];
  // Kept by key as the rows change under it; the first once it has gone.
  const activeKeyNow = activeKey !== undefined && keys.includes(activeKey) ? activeKey : keys[0];
  const active = rows.find((row) => row.key === activeKeyNow);
  const columns = sideBySide(groups);
  const toasts = useToast();
  const columnsRef = useRef<HTMLDivElement>(null);
  // The Needs you column scrolls on its own: the row the keys reach is brought into its view. Not one the pointer
  // reaches, or the list would slide under it.
  const movedByKeys = useRef(false);
  useEffect(() => {
    if (!movedByKeys.current) return;
    movedByKeys.current = false;
    if (activeKeyNow !== undefined) document.getElementById(`${listId}-${activeKeyNow}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeKeyNow, listId]);

  /** Closes it, the focus back where it was. */
  function dismiss(from: Opened<C>) {
    setOpened(undefined);
    requestAnimationFrame(from.restore);
  }

  function pick(row: SpotlightRow, asks: PickAsks) {
    if (opened === undefined) return;
    const { subject } = row;
    // A filter is taken into the field, in place of the colon typed, for its value to follow.
    if (subject.kind === 'filter') {
      setQuery(subject.prefix);
      setActiveKey(undefined);
      return;
    }
    const key = pickedKey(row, opened.place.current);
    // The view shows it already; its tile on the board is still somewhere to go.
    if (key === undefined && asks !== 'board') {
      if (subject.kind === 'agent' || subject.kind === 'shell') onPickCurrent(subject);
      return dismiss(opened);
    }
    if (key !== undefined) recordPick(key);
    setOpened(undefined);
    // The field opens over where ⌘K was pressed, and gives the focus back there.
    if (subject.kind === 'action' && subject.action === 'parkThought') return openParkThought(opened.restore);
    // The board shown is left as it is.
    if (subject.kind === 'board') return subject.board.id === board?.id ? dismiss(opened) : onBoard?.(subject.board);
    if (subject.kind === 'action' && subject.action === 'newBoard') return onNewBoard?.();
    if (subject.kind === 'action' && subject.action === 'newWhiteboard') return onNewWhiteboard?.();
    if (subject.kind === 'action' && (subject.action === 'pauseBoard' || subject.action === 'resumeBoard')) return board !== undefined ? onPauseBoard?.(board, subject.action === 'pauseBoard' ? 'pause' : 'resume') : undefined;
    // A draft opens on its board, in the board's window, wherever ⌘K was pressed.
    if (subject.kind === 'crew' && subject.draft !== undefined) return void window.agentBoard.windows.requestBoard({ kind: 'prefabDraft', id: subject.draft });
    if (subject.kind === 'crew') return onCrew(opened.place.context, subject.prefab, subject.describe === true);
    const shown =
      subject.kind === 'setting' || subject.kind === 'action'
        ? window.agentBoard.setup.openSettings(subject.kind === 'setting' ? subject.pane : undefined).then(
            () => true,
            (error: unknown) => {
              toasts.show({ id: 'open Settings', tone: 'error', message: `Could not open Settings: ${errorMessage(error)}` });
              return false;
            },
          )
        : onPick(opened.place.context, subject, asks);
    void Promise.resolve(shown).then((done) => done || requestAnimationFrame(opened.restore));
  }

  /** Picks the row as ↵ with `keys` held does; a click is ↵ with none. */
  function pickWith(row: SpotlightRow, keys: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>) {
    const asks = enterAsks(row, opened?.place, keys);
    // An agent opened from a message found in its conversation opens at that message; its tile only shown stays as it was.
    const hit = withHit(row).snippet;
    if (row.hits !== undefined && hit?.messageAt !== undefined && row.subject.kind === 'agent' && asks !== 'board') requestChatJump(row.subject.agent.sessionId, { ...hit, messageAt: hit.messageAt });
    pick(row, asks);
  }

  function startNew() {
    if (opened === undefined) return;
    setOpened(undefined);
    onNewAgent(opened.place.context, newName);
  }

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const index = activeKeyNow === undefined ? -1 : keys.indexOf(activeKeyNow);
    const step = ARROW_STEPS[event.key];
    if (columns && step !== undefined) {
      // Nothing is typed while the columns show, so ← → have no caret to move.
      event.preventDefault();
      movedByKeys.current = true;
      setActiveKey(spotlightStep(groups, activeKeyNow, step, columnsStacked(columnsRef.current)));
    } else if (event.key === 'Tab' && !event.shiftKey && active?.subject.kind === 'filter') {
      event.preventDefault();
      pick(active, 'view');
    } else if (event.key === 'Tab' && active?.hits !== undefined && active.hits.length > 1) {
      // ⇥ steps through the row's messages in place, ⇧⇥ back.
      event.preventDefault();
      const count = active.hits.length;
      setHitShown({ key: active.key, query, at: (shownHit(active) + (event.shiftKey ? count - 1 : 1)) % count });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (keys.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      movedByKeys.current = true;
      setActiveKey(keys[(index + step + keys.length) % keys.length]!);
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (active !== undefined) pickWith(active, event);
      else if (activeKeyNow === NEW_AGENT_KEY) startNew();
    }
  };

  const filtering = active?.subject.kind === 'filter';
  const hints = rowHints(active, place);
  // With room for two keys the pill says ⌘↵ only where ⇧↵ does nothing of its own; the foot says all three.
  const second = hints.shift !== undefined ? `${keyText('dialog.otherSide')} ${shortHint(hints.shift)}` : hints.beside ? `${keyText('dialog.besideFromSwitcher')} beside` : undefined;
  // The columns' keys and all three of ↵ are more than the foot's one line: it says ⇧↵ short, and leaves esc out.
  const crowded = columns && hints.shift !== undefined && hints.beside;
  const newAgentRow = offerNew && (
    <div
      id={`${listId}-${NEW_AGENT_KEY}`}
      className="spotlight-row"
      role="option"
      aria-selected={activeKeyNow === NEW_AGENT_KEY}
      data-active={activeKeyNow === NEW_AGENT_KEY || undefined}
      data-testid="spotlight-new-agent"
      onPointerMove={activeKeyNow === NEW_AGENT_KEY ? undefined : () => setActiveKey(NEW_AGENT_KEY)}
      onPointerDown={(event) => event.preventDefault()}
      onClick={startNew}
    >
      <span className="spotlight-mark" aria-hidden>
        <Plus />
      </span>
      <span className="spotlight-main">
        <span className="spotlight-name" title={`New agent named ‘${newName}’`}>
          New agent named ‘{newName}’
        </span>
      </span>
    </div>
  );
  return (
    <RadixDialog.Root open={opened !== undefined} onOpenChange={(open) => !open && opened !== undefined && dismiss(opened)}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="spotlight-scrim" />
        <RadixDialog.Content
          className="spotlight"
          aria-label="Jump to a session, zone or setting"
          aria-describedby={undefined}
          data-testid="spotlight"
          data-mode={place?.mode}
          onEscapeKeyDown={(event) => {
            // Not on to the board's own Esc, which would collapse the expanded tile or clear the selection.
            event.stopPropagation();
          }}
          // The focus is given back by hand: to where it was on Esc, to the session picked otherwise.
          onCloseAutoFocus={(event) => event.preventDefault()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <RadixDialog.Title className="visually-hidden">Jump to a session, zone or setting</RadixDialog.Title>
          <div className="spotlight-field">
            <Search aria-hidden />
            <input
              className="spotlight-input"
              role="combobox"
              aria-label="Jump to a session, zone or setting"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={activeKeyNow === undefined ? undefined : `${listId}-${activeKeyNow}`}
              aria-autocomplete="list"
              placeholder="Jump to a session, zone or setting…"
              spellCheck={false}
              autoComplete="off"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveKey(undefined);
              }}
              onKeyDown={onKeyDown}
            />
            <span className="spotlight-where" data-testid="spotlight-where">
              ↵ {second === undefined ? hints.enter : `${shortHint(hints.enter)} · ${second}`}
            </span>
          </div>
          <div className="spotlight-list" id={listId} role="listbox" aria-label="Sessions, zones and settings">
            {newLeads && newAgentRow}
            {groups.map((group, index) => {
              // In a column a row is compact: no pill or action beside it, for its name to have the room.
              const rowsOf = (shown: SpotlightGroup, compact = false) => (
                <Fragment key={shown.label ?? index}>
                  {shown.label !== undefined && (
                    <div className="spotlight-group" role="presentation" data-group={shown.label}>
                      {shown.label}
                      {shown.label === NEEDS_YOU_GROUP && ` · ${shown.rows.length}`}
                    </div>
                  )}
                  {shown.rows.map((row) => (
                    <SpotlightResult key={row.key} id={`${listId}-${row.key}`} row={withHit(row)} active={row.key === activeKeyNow} compact={compact} onHover={() => setActiveKey(row.key)} onPick={() => pickWith(row, NO_KEYS)} />
                  ))}
                </Fragment>
              );
              // Side by side, Recent is drawn in the Needs you group's place, beside it.
              if (columns && group.label === RECENT_GROUP) return null;
              if (!columns || group.label !== NEEDS_YOU_GROUP) return rowsOf(group);
              const recent = groups.find((other) => other.label === RECENT_GROUP)!;
              return (
                <div key="columns" ref={columnsRef} className="spotlight-columns" role="presentation" data-testid="spotlight-columns">
                  <div className="spotlight-column" role="presentation" data-column="needs-you">
                    {rowsOf(group, true)}
                  </div>
                  <div className="spotlight-column" role="presentation" data-column="recent">
                    {rowsOf(recent, true)}
                  </div>
                </div>
              );
            })}
            {!newLeads && newAgentRow}
            {note !== undefined && (
              <p className="spotlight-empty" role="status" data-testid="spotlight-note">
                {note}
              </p>
            )}
            {rows.length === 0 && !offerNew && note === undefined && <p className="spotlight-empty">{newName === '' ? 'Nothing on the board yet' : 'Nothing matches'}</p>}
          </div>
          <div className="spotlight-foot" aria-hidden>
            <span>
              {keysText('dialog.move').map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}{' '}
              move
            </span>
            {columns && (
              <span>
                {keysText('dialog.column').map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}{' '}
                column
              </span>
            )}
            <span>
              {/* ↵ or ⇥ takes a filter into the field. */}
              <Kbd>{keyText('dialog.pick')}</Kbd>
              {filtering && <Kbd>⇥</Kbd>} {filtering ? 'take' : hints.shift === undefined ? shortHint(hints.enter) : hints.enter}
            </span>
            {hints.shift !== undefined && (
              <span>
                <Kbd>{keyText('dialog.otherSide')}</Kbd> {crowded ? shortHint(hints.shift) : hints.shift}
              </span>
            )}
            {hints.beside && (
              <span>
                <Kbd>{keyText('dialog.besideFromSwitcher')}</Kbd> beside
              </span>
            )}
            {active?.hits !== undefined && active.hits.length > 1 && (
              <span>
                <Kbd>⇥</Kbd> next hit
              </span>
            )}
            {/* Short with another key or the columns there too, for the foot to keep to one line. */}
            {!crowded && (
              <span>
                <Kbd>{keyText('dialog.close')}</Kbd> {columns || second !== undefined ? 'back' : 'back to where you were'}
              </span>
            )}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

/**
 * What the switcher reads from GitHub as it is typed in, through the daemon's gh: once a `pr:` filter is typed, the open
 * pull requests of the board's repos (once each time it opens); for a pasted pull request link, its title and author.
 * Nothing is asked while it is shut. If the open pull requests can't be read, `searchFailed` says why; a pasted link's
 * details that can't be read are left out, and its rows say less.
 */
function usePullRequestsFound(
  open: boolean,
  query: string,
): { openPullRequests?: readonly OpenPullRequest[]; searchFailed?: string; pastedPullRequest?: { repo: string; number: number; title: string; author: string } } {
  const [openPullRequests, setOpenPullRequests] = useState<readonly OpenPullRequest[]>();
  const [searchFailed, setSearchFailed] = useState<string>();
  const [pasted, setPasted] = useState<{ repo: string; number: number; title: string; author: string }>();
  const wantsOpen = open && parseFilters(query).filters.some((filter) => filter.prefix === 'pr:');
  useEffect(() => {
    if (open) return;
    setOpenPullRequests(undefined);
    setSearchFailed(undefined);
  }, [open]);
  const asked = openPullRequests !== undefined;
  useEffect(() => {
    if (!wantsOpen || asked) return;
    let live = true;
    window.agentBoard.pullRequests.search().then(
      (found) => live && setOpenPullRequests(found),
      (error: unknown) => {
        if (!live) return;
        setOpenPullRequests([]);
        setSearchFailed(ipcErrorMessage(error));
      },
    );
    return () => {
      live = false;
    };
  }, [wantsOpen, asked]);
  const link = open ? pullRequestOfUrl(query.trim()) : undefined;
  const linkRepo = link?.repo;
  const linkNumber = link?.number;
  useEffect(() => {
    if (linkRepo === undefined || linkNumber === undefined) return;
    let live = true;
    window.agentBoard.pullRequests.details({ repo: linkRepo, number: linkNumber }).then(
      (details) => live && setPasted({ repo: linkRepo, number: linkNumber, title: details.title, author: details.author }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [linkRepo, linkNumber]);
  return { openPullRequests, searchFailed, pastedPullRequest: pasted };
}

/** How long typing rests before the conversations are searched. */
const CHATS_SEARCH_WAIT = 120;

/**
 * The agents whose conversations match what is typed: searched once typing rests, and only for words of three letters or
 * more with no filter, while it is open. The daemon's index answers; with the setting off it finds nothing. A failed
 * search finds nothing either: the rest of the list still shows.
 */
function useChatsFound(open: boolean, query: string): ChatSearchResult | undefined {
  const { filters, rest } = parseFilters(query);
  const words = open && filters.length === 0 && rest.trim().length >= 3 ? rest.trim() : undefined;
  const [found, setFound] = useState<{ words: string; result: ChatSearchResult }>();
  useEffect(() => {
    if (words === undefined) return;
    let live = true;
    const wait = setTimeout(() => {
      window.agentBoard.agents.searchChats(words).then(
        (result) => live && setFound({ words, result }),
        () => live && setFound({ words, result: { sessions: [] } }),
      );
    }, CHATS_SEARCH_WAIT);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [words]);
  if (words === undefined || found === undefined) return undefined;
  // While the next search runs, what the last found that still holds these words, unmarked: rows that came and went
  // on every key would jump the list about.
  return found.words === words ? found.result : stillFound(found.result, words);
}

/** Whether the two columns sit one above the other, as a narrow window lays them out. */
function columnsStacked(columns: HTMLElement | null): boolean {
  const [left, right] = columns?.children ?? [];
  return left !== undefined && right !== undefined && right.getBoundingClientRect().top > left.getBoundingClientRect().top;
}

/** The arrow keys, as the moves `spotlightStep` makes. */
const ARROW_STEPS: Partial<Record<string, SpotlightStep>> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/** One row of the list: what it is, its name and sub line, and what ↵ does to it. */
export function SpotlightResult({ id, row, active, compact = false, onHover, onPick }: { id: string; row: SpotlightRow; active: boolean; compact?: boolean; onHover(): void; onPick(): void }) {
  const { subject } = row;
  const shows = useNeedsYouShows();
  const prefabs = usePrefabs();
  const crewMembers = subject.kind === 'crew' && subject.draft === undefined ? prefabs.find((prefab) => prefab.name === subject.prefab)?.members : undefined;
  return (
    <div
      id={id}
      className="spotlight-row"
      role="option"
      aria-selected={active}
      data-active={active || undefined}
      data-testid="spotlight-row"
      data-kind={subject.kind}
      onPointerMove={active ? undefined : onHover}
      // Not the field's focus: the pick happens on the click.
      onPointerDown={(event) => event.preventDefault()}
      onClick={onPick}
    >
      <span className="spotlight-mark" aria-hidden>
        {subject.kind === 'filter' ? (
          <ListFilter />
        ) : subject.kind === 'crew' ? (
          subject.draft !== undefined ? (
            <Shapes />
          ) : subject.describe === true ? (
            <MessageSquareText />
          ) : crewMembers === undefined ? (
            <LibraryBig />
          ) : (
            <CrewFaces members={crewMembers} most={3} />
          )
        ) : subject.kind === 'setting' || subject.kind === 'action' ? (
          (() => {
            const Icon = subject.kind === 'action' ? ACTION_ICONS[subject.action] : Settings;
            return <Icon />;
          })()
        ) : subject.kind === 'board' ? (
          <BoardDot board={subject.board} />
        ) : subject.kind === 'item' ? (
          <ItemIcon kind={subject.item.kind} />
        ) : subject.kind === 'document' ? (
          <BookOpen />
        ) : subject.kind === 'pr' ? (
          <GitPullRequest />
        ) : subject.kind === 'web' ? (
          <Globe />
        ) : subject.kind === 'zone' ? (
          // A zone's colour is its data, not a theme token.
          <span className="spotlight-zone-ring" style={{ '--zone-color': subject.zone.color } as CSSProperties} />
        ) : (
          <HarnessMark harness={subject.kind === 'agent' ? subject.agent.harness : 'shell'} />
        )}
      </span>
      <span className="spotlight-main">
        <span className="spotlight-name" title={row.name}>
          <Marked text={row.name} marks={row.marks} />
        </span>
        {row.snippet === undefined ? (
          <span className="spotlight-sub" data-purpose={row.purpose || undefined} title={row.sub}>
            {row.sub}
          </span>
        ) : (
          <span className="spotlight-sub" data-testid="spotlight-snippet" title={row.snippet.text}>
            <span className="spotlight-field-label" data-field={row.snippet.label}>
              {[row.snippet.label, row.snippet.who, row.snippet.ago].filter((part) => part !== undefined).join(' · ')}
            </span>
            <Marked text={row.snippet.text} marks={row.snippet.marks} />
          </span>
        )}
      </span>
      {row.board !== undefined && (
        // A board's colour is its data, not a theme token.
        <span className="spotlight-board-chip" data-testid="spotlight-board-chip" style={{ '--board-color': row.board.color } as CSSProperties} title={`On ${row.board.name}`}>
          {row.board.name}
        </span>
      )}
      {row.hits !== undefined && row.hits.length > 1 && row.snippet !== undefined && (
        <span className="spotlight-hit-count" data-testid="spotlight-hit-count" title="⇥ for the next message">
          {row.hits.indexOf(row.snippet) + 1}/{row.hits.length} ⇥
        </span>
      )}
      {compact ? null : subject.kind === 'agent' ? (
        <StatusPill {...agentPill(subject.agent, shows, TILE_STATE_LABELS)} title={stateLabel(subject.agent)} />
      ) : subject.kind === 'shell' ? (
        <Tag>shell</Tag>
      ) : subject.kind === 'zone' ? (
        <span className="spotlight-act">show zone</span>
      ) : subject.kind === 'item' ? (
        <span className="spotlight-act">show</span>
      ) : subject.kind === 'document' ? (
        <span className="spotlight-act">open doc</span>
      ) : subject.kind === 'pr' ? (
        <span className="spotlight-act">open PR</span>
      ) : subject.kind === 'web' ? (
        <span className="spotlight-act">open page</span>
      ) : subject.kind === 'action' ? (
        <span className="spotlight-act">run</span>
      ) : subject.kind === 'filter' ? (
        <span className="spotlight-act">filter</span>
      ) : subject.kind === 'board' ? (
        <span className="spotlight-act">switch board</span>
      ) : (
        <span className="spotlight-act">{subject.kind === 'crew' ? 'open' : 'open setting'}</span>
      )}
    </div>
  );
}

/** The text with the matched letters marked, a run of them as one mark. */
function Marked({ text, marks }: { text: string; marks: readonly number[] }) {
  if (marks.length === 0) return text;
  const marked = new Set(marks);
  const parts: { text: string; mark: boolean }[] = [];
  for (let index = 0; index < text.length; index++) {
    const letter = text[index]!;
    const mark = marked.has(index);
    const last = parts.at(-1);
    if (last?.mark === mark) last.text += letter;
    else parts.push({ text: letter, mark });
  }
  return parts.map((part, index) => (part.mark ? <mark key={index}>{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>));
}
