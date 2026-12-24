import { memo, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { MAX_BOARD_NAME, type Agent, type Board, type IntakeFlow, type NeedsYouShows, type Shell, type Zone } from '@agent-board/daemon/protocol';
import { BellOff, FolderGit2, LayoutGrid, Pause, Play, Plus, Search, Workflow } from 'lucide-react';
import { keyText } from '../keys/registry';
import { MoreMenu } from '../board/MoreMenu';
import { FullScreen } from '../board/items/FullScreen';
import { Badge, Button, ContextMenu, EditableName, Input, Tag, useRenaming } from '../ui';
import { useNowForSince } from '../inbox/use-now';
import { boardEntries, useBoardActions } from './board-entries';
import { pausedAgo } from './board-pause';
import { BoardDot } from './BoardDot';
import { boardPreview, boardsMatching, boardTally, homeKey, keepUnchanged, listsByBoard, type HomeFocus, needsYouLine, type BoardLists, type BoardTally } from './boards-home';
import { movedOrder, repoName } from './boards-menu';
import { heldLine, type FlowBoardSummary } from '../flowboard/flow-board-data';

/** The drag's type: a board's card moved within the grid, and nothing dropped from outside it. */
const CARD_DRAG = 'application/x-agent-board-board-card';

/** A board with nothing on it, for a card drawn before its board's lists are sliced. */
const NOTHING: BoardLists = { agents: [], shells: [], zones: [] };

/** Where `element`, the focus, is in the home, for its keys (`homeKey`). */
function focusOf(element: EventTarget | null): HomeFocus {
  if (element instanceof HTMLInputElement && element.classList.contains('boards-home-search')) return { in: 'search', text: element.value };
  return element instanceof Element && element.closest('.editable-name-field') !== null ? { in: 'rename' } : { in: 'elsewhere' };
}

/** The Esc key, for asking `homeKey` whether Esc stays in the home. */
const ESCAPE = { key: 'Escape', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

export interface BoardsHomeProps {
  /** Every board, in the user's order. */
  boards: readonly Board[];
  /** The board shown, outlined. */
  current: Board | undefined;
  /** How many agents need you on each board, by id: the board menu's counts. */
  counts: ReadonlyMap<string, number>;
  /** Every board's agents, shells and zones, which the previews and counts are drawn from. */
  agents: readonly Agent[];
  shells: readonly Shell[];
  zones: readonly Zone[];
  shows: NeedsYouShows;
  /** Shows the board picked; the home closes. */
  onOpen(board: Board): void;
  /** Opens a board's settings sheet. */
  onSettings(board: Board): void;
  /** Asks to pause a board, or resumes a paused one. */
  onPause(board: Board): void;
  /** Asks to delete a board. */
  onDelete(board: Board): void;
  /** Makes a board and opens it. */
  onNew(): void;
  /** Makes a flow board and opens it. */
  onNewFlow(): void;
  /** Each flow board's flows and what waits at its Your approval, by id. */
  flowBoards?: ReadonlyMap<string, FlowBoardSummary>;
  onClose(): void;
  /** Drawn open in place, not over the board: for a gallery. */
  inline?: boolean;
}

/**
 * The Boards home: every board as a card, in the user's order, with a small map of it drawn from its zones' and tiles'
 * stored places, how many agents need you on it and how many run. A click or Enter on a card shows that board; its ⋯ or
 * a right-click has the board menu's own; a card dragged onto another reorders them. Search narrows the cards by name,
 * and Enter in it shows the first.
 */
export function BoardsHome({ boards, current, counts, agents, shells, zones, shows, onOpen, onSettings, onPause, onDelete, onNew, onNewFlow, flowBoards, onClose, inline }: BoardsHomeProps) {
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<string>();
  const { rename, mute, reorder } = useBoardActions();
  const shown = boardsMatching(boards, query);
  // Each board's own lists, in one pass, a board's slice kept while nothing on it changes, so its card's map is drawn
  // again only when its own agents, shells or zones do.
  const sliced = useRef<ReadonlyMap<string, BoardLists>>(new Map());
  const slices = useMemo(() => {
    sliced.current = keepUnchanged(sliced.current, listsByBoard(boards.map((board) => board.id), { agents, shells, zones }));
    return sliced.current;
  }, [boards, agents, shells, zones]);
  const line = needsYouLine(boards, counts);
  const drop = (target: string) => {
    const order = dragging === undefined ? undefined : movedOrder(boards.map((board) => board.id), dragging, target);
    setDragging(undefined);
    setOver(undefined);
    if (order !== undefined) reorder(order);
  };
  return (
    <FullScreen
      className="boards-home"
      testId="boards-home"
      title="Boards"
      face={<LayoutGrid />}
      count={boards.length}
      beside={
        line !== undefined && (
          <Tag tone="warning" className="boards-home-asking" data-testid="boards-home-asking">
            {line}
          </Tag>
        )
      }
      headEnd={
        <>
          <Button size="sm" variant="ghost" icon={<Workflow />} onClick={onNewFlow}>
            New flow board
          </Button>
          <Button size="sm" variant="primary" icon={<Plus />} onClick={onNew}>
            New board
          </Button>
        </>
      }
      bar={
        <Input
          size="sm"
          type="search"
          icon={<Search />}
          className="boards-home-search"
          aria-label="Find a board"
          placeholder="Find a board…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      }
      keys={[
        { keys: '↵', label: 'Show the board' },
        { keys: keyText('move.board'), label: 'Board 1–9' },
        { keys: keyText('move.allBoards'), label: 'Close' },
      ]}
      initialFocus={(root) => root.querySelector<HTMLElement>('.boards-home-search')}
      // Esc clears the search's text or cancels a rename before it closes the home. The frame closes on Esc itself, in
      // the capture phase, before the field's own handler: it is asked first.
      escapeStays={(focused) => homeKey(ESCAPE, focusOf(focused), boards, shown)?.do !== 'close'}
      onKeyDown={(event) => {
        // The home answers its own keys, from the search field too, where the board's keys are the text's.
        const action = homeKey(event.nativeEvent, focusOf(event.target), boards, shown);
        if (action === undefined || action.do === 'stay') return;
        if (action.do === 'clear') {
          setQuery('');
          return;
        }
        // The frame closes on Esc itself.
        if (action.do === 'close' && event.key === 'Escape') return;
        event.preventDefault();
        if (action.do === 'show') onOpen(action.board);
        else onClose();
      }}
      onClose={onClose}
      inline={inline}
    >
      {shown.length === 0 ? (
        <p className="boards-home-none">No board is called that.</p>
      ) : (
        <ul className="boards-home-grid" aria-label="Boards" onDragLeave={(event) => event.currentTarget.contains(event.relatedTarget as Node | null) || setOver(undefined)}>
          {shown.map((board) => (
            <BoardCard
              key={board.id}
              board={board}
              current={board.id === current?.id}
              count={counts.get(board.id) ?? 0}
              own={slices.get(board.id) ?? NOTHING}
              shows={shows}
              flow={flowBoards?.get(board.id)}
              dragging={dragging === board.id}
              over={over === board.id && dragging !== board.id}
              onOpen={() => onOpen(board)}
              onRename={(name) => rename(board, name)}
              onMute={() => mute(board, !board.muted)}
              onPause={() => onPause(board)}
              onSettings={() => onSettings(board)}
              only={boards.length === 1}
              onDelete={() => onDelete(board)}
              onDragStart={(event) => {
                event.dataTransfer.setData(CARD_DRAG, board.id);
                event.dataTransfer.effectAllowed = 'move';
                setDragging(board.id);
              }}
              onDragOver={(event) => {
                if (dragging === undefined || !event.dataTransfer.types.includes(CARD_DRAG)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setOver(board.id);
              }}
              onDrop={(event) => {
                event.preventDefault();
                drop(board.id);
              }}
              onDragEnd={() => {
                setDragging(undefined);
                setOver(undefined);
              }}
            />
          ))}
          {query.trim() === '' && (
            <li className="boards-home-new-card">
              <button type="button" className="boards-home-new" onClick={onNew}>
                <Plus aria-hidden />
                New board
              </button>
            </li>
          )}
        </ul>
      )}
    </FullScreen>
  );
}

interface BoardCardProps {
  board: Board;
  current: boolean;
  count: number;
  /** The board's own agents, shells and zones (`listsByBoard`). */
  own: BoardLists;
  shows: NeedsYouShows;
  /** For a flow board: its flows and what waits at its Your approval, once read. */
  flow: FlowBoardSummary | undefined;
  dragging: boolean;
  over: boolean;
  onOpen(): void;
  onRename(name: string): Promise<unknown>;
  onMute(): void;
  onPause(): void;
  onSettings(): void;
  /** Whether it is the only board, which can't be deleted. */
  only: boolean;
  onDelete(): void;
  onDragStart(event: DragEvent<HTMLLIElement>): void;
  onDragOver(event: DragEvent<HTMLLIElement>): void;
  onDrop(event: DragEvent<HTMLLIElement>): void;
  onDragEnd(): void;
}

function BoardCard({ board, current, count, own, shows, flow, dragging, over, onOpen, onRename, onMute, onPause, onSettings, only, onDelete, ...drag }: BoardCardProps) {
  const renaming = useRenaming(board.name, onRename);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  const entries = boardEntries(board, only, { rename: renaming.startSoon, mute: onMute, pause: onPause, settings: onSettings, delete: onDelete });
  const paused = board.pausedAt !== null;
  const tally = useMemo(() => boardTally(own), [own]);
  const name = <EditableName value={board.name} renaming={renaming} label="Board name" maxLength={MAX_BOARD_NAME} className="boards-home-name" />;
  const head = (
    <span className="boards-home-card-head">
      <BoardDot board={board} />
      {renaming.editing ? name : <span className="boards-home-name-wrap">{name}</span>}
      <span className="boards-home-count">
        {/* A paused board's Resume sits here, drawn over the card as a button can't be inside its button. */}
        {/* A flow board has no agents to need you: what waits at its Your approval is in its meta line. */}
        {paused ? (
          <span className="boards-home-resume-room" />
        ) : board.kind === 'flow' ? null : (
          <>
            {board.muted && <BellOff className="boards-home-muted" aria-label="Muted" />}
            <Badge tone={board.muted || count === 0 ? 'neutral' : 'attention'} data-quiet={count === 0 || undefined} aria-label={`${count} need${count === 1 ? 's' : ''} you`}>
              {count}
            </Badge>
          </>
        )}
      </span>
    </span>
  );
  const body = (
    <>
      {/* A paused board marks no tile, as its count is 0. */}
      {board.kind === 'flow' ? (
        <FlowMap flows={flow?.flows ?? null} boardColor={board.color} />
      ) : (
        <BoardMap own={own} shows={shows} marks={!paused} paused={paused} resting={tally.live} empty={isEmpty(tally)} />
      )}
      {head}
      <span className="boards-home-meta">
        {board.defaultRepo !== null && (
          <span className="boards-home-repo" title={board.defaultRepo}>
            <FolderGit2 aria-hidden />
            <span className="boards-home-repo-name">{repoName(board.defaultRepo)}</span>
          </span>
        )}
        {board.kind === 'flow' && <Tag className="boards-home-flow">Flow board</Tag>}
        <span className="boards-home-tally">{board.kind === 'flow' ? (flow === undefined ? '' : heldLine(flow.held) || 'Nothing at Your approval') : board.pausedAt !== null ? <PausedAgo pausedAt={board.pausedAt} muted={board.muted} /> : board.muted ? `Muted · ${tallyText(tally)}` : tallyText(tally)}</span>
      </span>
    </>
  );
  return (
    <li
      className="boards-home-card"
      data-testid="boards-home-card"
      data-id={board.id}
      data-current={current || undefined}
      data-muted={board.muted || undefined}
      data-paused={paused || undefined}
      data-dragging={dragging || undefined}
      data-over={over || undefined}
      draggable={!renaming.editing}
      style={{ '--board-color': board.color } as CSSProperties}
      onContextMenu={(event) => {
        if (renaming.editing) return;
        event.preventDefault();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }}
      {...drag}
    >
      {renaming.editing ? (
        <div className="boards-home-open">{body}</div>
      ) : (
        <button type="button" className="boards-home-open" aria-current={current ? 'page' : undefined} onClick={onOpen}>
          {body}
        </button>
      )}
      {paused && (
        <Button size="xs" variant="secondary" className="boards-home-resume" icon={<Play />} aria-label={`Resume ${board.name}`} onClick={onPause}>
          Resume
        </Button>
      )}
      <MoreMenu entries={entries} size="xs" aria-label={`More for ${board.name}`} className="boards-home-more" />
      {menuAt !== undefined && <ContextMenu at={menuAt} entries={entries} label={`${board.name} menu`} onClose={() => setMenuAt(undefined)} />}
    </li>
  );
}

/** A paused card's line under its name: when it was paused, kept current, after "Muted" while it is muted. */
function PausedAgo({ pausedAt, muted }: { pausedAt: string; muted: boolean }) {
  const now = useNowForSince(pausedAt);
  return muted ? `Muted · ${pausedAgo(pausedAt, now)}` : pausedAgo(pausedAt, now);
}

/** A card's line under its name: its zones and agents running, or that it is empty. */
/** A board with no zone and no agent. */
function isEmpty(tally: BoardTally): boolean {
  return tally.zones === 0 && tally.live === 0;
}

function tallyText(tally: BoardTally): string {
  if (isEmpty(tally)) return 'Empty board';
  return `${tally.zones} zone${tally.zones === 1 ? '' : 's'} · ${tally.running} running`;
}

/** How many of a flow board's flows its small map draws, one lane each, each lane's size in its SVG, and how far down the next one starts. */
const FLOW_MAP = { lanes: 4, width: 300, height: 44, pitch: 56 } as const;

/**
 * A flow board's small map: its flows as lanes in their colours, each a source's pill, a step's card and an end's pill
 * joined by a line, as the flow board draws them, each in its flow's colour or else the board's; the lane of a paused
 * flow dashed. Blank until its flows are read.
 */
const FlowMap = memo(function FlowMap({ flows, boardColor }: { flows: readonly IntakeFlow[] | null; boardColor: string }) {
  const shown = flows?.slice(0, FLOW_MAP.lanes) ?? [];
  const { width, height, pitch } = FLOW_MAP;
  return (
    <span className="boards-home-map" aria-hidden>
      {shown.length > 0 && (
        <svg viewBox={`0 0 ${width} ${(shown.length - 1) * pitch + height}`} preserveAspectRatio="xMidYMid meet">
          {shown.map((flow, index) => {
            const top = index * pitch;
            const middle = top + height / 2;
            return (
              <g key={flow.id} className="boards-home-map-flow" data-paused={flow.paused || undefined} style={{ '--zone-color': flow.color ?? boardColor } as CSSProperties}>
                <rect className="boards-home-map-zone" x={0} y={top} width={width} height={height} rx={10} />
                <path className="boards-home-map-line" d={`M 80 ${middle} H 130 M 180 ${middle} H 220`} />
                <rect className="boards-home-map-tile" x={16} y={middle - 8} width={64} height={16} rx={8} />
                <rect className="boards-home-map-tile" x={130} y={middle - 13} width={50} height={26} rx={4} />
                <rect className="boards-home-map-tile" x={220} y={middle - 8} width={64} height={16} rx={8} />
              </g>
            );
          })}
        </svg>
      )}
      {flows !== null && flows.length === 0 && <span className="boards-home-map-empty">No flows yet</span>}
    </span>
  );
});

/**
 * A board's small map: its zones' outlines in their colours and its tiles as boxes, the ones waiting on you ringed, in one
 * SVG drawn from stored places. A paused board's is veiled, with how many agents rest on it.
 */
interface BoardMapProps {
  own: BoardLists;
  shows: NeedsYouShows;
  marks: boolean;
  paused: boolean;
  resting: number;
  empty: boolean;
}

const BoardMap = memo(function BoardMap({ own, shows, marks, paused, resting, empty }: BoardMapProps) {
  const preview = useMemo(() => boardPreview(own, shows, { marks }), [own, shows, marks]);
  const { frame } = preview;
  return (
    <span className="boards-home-map" aria-hidden>
      {frame !== undefined && (
        <svg viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`} preserveAspectRatio="xMidYMid meet">
          {preview.zones.map((zone) => (
            <rect key={zone.id} className="boards-home-map-zone" x={zone.x} y={zone.y} width={zone.width} height={zone.height} rx={16} style={{ '--zone-color': zone.color } as CSSProperties} />
          ))}
          {preview.tiles.map((tile) => (
            <rect key={tile.id} className="boards-home-map-tile" data-waiting={tile.waiting || undefined} x={tile.x} y={tile.y} width={tile.width} height={tile.height} rx={10} />
          ))}
        </svg>
      )}
      {empty && !paused && <span className="boards-home-map-empty">Empty board</span>}
      {paused && (
        <span className="boards-home-veil">
          <span className="boards-home-veil-pill">
            <Pause aria-hidden />
            {resting > 0 ? `Paused · ${resting} resting` : 'Paused'}
          </span>
        </span>
      )}
    </span>
  );
});
