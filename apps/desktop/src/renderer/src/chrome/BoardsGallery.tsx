import { ChevronDown } from 'lucide-react';
import { ZONE_COLORS, type Agent, type AgentState, type Board, type IntakeFlow, type LibraryPrefab, type Zone } from '@agent-board/daemon/protocol';
import type { FlowBoardSummary } from '../flowboard/flow-board-data';
import { galleryAgent } from '../board/TileGallery';
import { FixedNow } from '../inbox/use-now';
import { Button, Input, Island, PopoverPreview } from '../ui';
import { BoardDot } from './BoardDot';
import { BOARD_MENU_SEARCH, PausedPill } from './BoardMenu';
import { BoardSettingsDialog } from './BoardSettingsDialog';
import { BoardsHome } from './BoardsHome';
import { BrandMark } from './BrandMark';
import { BoardsSection } from './BoardsSection';
import { DeleteBoardDialog } from './DeleteBoardDialog';
import { NewBoardDialog } from './NewBoardDialog';
import { PauseBoardDialog } from './PauseBoardDialog';
import { PausedBar } from './PausedBar';
import { newBoardDraft, withName, withPlace, type NewBoardDraft } from './new-board';

const noop = () => undefined;
const quiet = () => Promise.resolve();

const [blue, green, amber, , violet, , , , , , , , , brown] = ZONE_COLORS;

const board = (id: string, name: string, color: string, extra: Partial<Board> = {}): Board => ({
  kind: 'board',
  id,
  name,
  icon: null,
  color,
  defaultRepo: null,
  defaultFolder: null,
  position: 0,
  pausedAt: null,
  createdAt: '2026-01-05T09:00:00.000Z',
  lastOpenedAt: null,
  owner: 'gallery',
  muted: false,
  ...extra,
});

/** A board of each kind the Boards section draws: the one shown, one with agents waiting, a muted one, a paused one, a flow board. */
const GALLERY_BOARDS: readonly Board[] = [
  board('brd-payments', 'Payments', amber!, { defaultRepo: '/Users/me/code/checkout-service' }),
  board('brd-infra', 'Infrastructure migrations for the second quarter', blue!, { icon: '🛠' }),
  board('brd-docs', 'Docs', green!, { muted: true }),
  board('brd-design', 'Design review', violet!, { pausedAt: '2026-01-06T09:00:00.000Z' }),
  board('brd-scratch', 'Scratch', brown!),
  board('brd-intake', 'Intake', blue!, { kind: 'flow' }),
];

/** The flow board's flows, one paused, and the items waiting at its Your OK. */
const FLOW_BOARDS: ReadonlyMap<string, FlowBoardSummary> = new Map([
  [
    'brd-intake',
    {
      flows: [
        { id: 'flw-issues', color: null, paused: false },
        { id: 'flw-incidents', color: amber!, paused: false },
        { id: 'flw-deploys', color: green!, paused: true },
      ] as IntakeFlow[],
      held: { count: 3, more: false },
    },
  ],
]);

/** What the searched menu has typed: it finds Payments by its name. */
const GALLERY_SEARCH = 'pay';

const COUNTS = new Map([
  ['brd-payments', 1],
  ['brd-infra', 3],
  ['brd-docs', 2],
]);

/** A zone on a gallery board: only what the Boards home's maps and counts read. */
const zone = (id: string, boardId: string, color: string, x: number, y: number, width: number, height: number): Zone =>
  ({ id, boardId, name: id, color, x, y, width, height }) as unknown as Zone;

const GALLERY_ZONES: readonly Zone[] = [
  zone('z-api', 'brd-payments', blue!, 0, 0, 880, 520),
  zone('z-web', 'brd-payments', green!, 960, 0, 600, 520),
  zone('z-db', 'brd-infra', violet!, 0, 0, 1200, 400),
  zone('z-net', 'brd-infra', amber!, 0, 480, 560, 360),
  zone('z-ci', 'brd-infra', brown!, 640, 480, 560, 360),
  zone('z-guide', 'brd-docs', green!, 0, 0, 700, 420),
  zone('z-review', 'brd-design', violet!, 0, 0, 900, 500),
];

/** An agent in a gallery zone, at a place in it; `asks` raises a flag to you. */
const placed = (id: string, zoneId: string, state: AgentState, x: number, y: number, asks = false): Agent => ({
  ...galleryAgent(state),
  sessionId: id,
  zoneId,
  position: { x, y, z: 0 },
  flag: asks ? { id: 1, reason: 'Which branch?', at: '2026-01-06T09:00:00.000Z', to: 'user', via: null } : null,
  seen: !asks,
});

const GALLERY_AGENTS: readonly Agent[] = [
  placed('a1', 'z-api', 'running', 40, 60),
  placed('a2', 'z-api', 'waiting', 320, 60, true),
  placed('a3', 'z-api', 'thinking', 40, 240),
  placed('a4', 'z-web', 'idle', 40, 60),
  placed('a5', 'z-db', 'running', 40, 60),
  placed('a6', 'z-db', 'waiting', 320, 60, true),
  placed('a7', 'z-db', 'needs-permission', 600, 60, true),
  placed('a8', 'z-net', 'waiting', 40, 60, true),
  placed('a9', 'z-ci', 'running', 40, 60),
  placed('a10', 'z-guide', 'waiting', 40, 60, true),
  placed('a11', 'z-guide', 'waiting', 320, 60, true),
  placed('a12', 'z-review', 'hibernated', 40, 60),
  placed('a13', 'z-review', 'hibernated', 320, 60),
];

/**
 * The board menu's Boards section, its panel drawn open, with a row of each kind: the board shown (ticked), one with
 * agents that need you, a muted one (its count grey), a paused one and a long name. Then the same searched, with only
 * the board it finds and no grip to drag it by. Then a board's settings sheet, with a default repo and folder.
 */
export function BoardsGallery() {
  return (
    <section className="boards-gallery" data-testid="boards-gallery" aria-label="Boards in the board menu">
      <PopoverPreview className="board-menu-popover boards-gallery-menu" aria-label="Board menu">
        <div className="board-menu-panel">
          <div className="board-menu-sections">
            <BoardsSection
              boards={GALLERY_BOARDS}
              current={GALLERY_BOARDS[0]}
              search=""
              counts={COUNTS}
              onOpen={noop}
              onRename={quiet}
              onMute={noop}
              onReorder={noop}
              onPause={noop}
              onSettings={noop}
              onDelete={noop}
              onNew={noop}
              onNewFlow={noop}
              flowBoards={FLOW_BOARDS}
              onAllBoards={noop}
            />
          </div>
        </div>
      </PopoverPreview>
      <PopoverPreview className="board-menu-popover boards-gallery-menu" aria-label="Board menu, searched">
        <div className="board-menu-panel">
          <div className="board-menu-search">
            <Input size="sm" type="search" aria-label={BOARD_MENU_SEARCH} placeholder={BOARD_MENU_SEARCH} value={GALLERY_SEARCH} readOnly />
          </div>
          <div className="board-menu-sections">
            <BoardsSection
              boards={GALLERY_BOARDS}
              current={GALLERY_BOARDS[0]}
              search={GALLERY_SEARCH}
              counts={COUNTS}
              onOpen={noop}
              onRename={quiet}
              onMute={noop}
              onReorder={noop}
              onPause={noop}
              onSettings={noop}
              onDelete={noop}
              onNew={noop}
              onNewFlow={noop}
              flowBoards={FLOW_BOARDS}
              onAllBoards={noop}
            />
          </div>
        </div>
      </PopoverPreview>
      <div className="boards-gallery-sheet">
        <BoardSettingsDialog inline board={{ ...GALLERY_BOARDS[0]!, defaultFolder: 'packages/web' }} onClose={noop} />
      </div>
      {/* A board with no default repo: new agents on it ask where to start. */}
      <div className="boards-gallery-sheet">
        <BoardSettingsDialog inline board={GALLERY_BOARDS[4]!} onClose={noop} />
      </div>
    </section>
  );
}

/** The Boards home, drawn open in place: the board shown outlined, one waiting on you, a muted one, a paused one, an empty one. */
export function BoardsHomeGallery() {
  return (
    <section className="boards-home-gallery" data-testid="boards-home-gallery" aria-label="The Boards home">
      {/* Two days after Design review was paused, whatever the day, for its card's line. */}
      <FixedNow.Provider value={GALLERY_NOW}>
        <BoardsHome
          inline
          boards={GALLERY_BOARDS}
          current={GALLERY_BOARDS[0]}
          counts={COUNTS}
          agents={GALLERY_AGENTS}
          shells={[]}
          zones={GALLERY_ZONES}
          shows="explicit"
          onOpen={noop}
          onSettings={noop}
          onPause={noop}
          onDelete={noop}
          onNew={noop}
          onNewFlow={noop}
          flowBoards={FLOW_BOARDS}
          onClose={noop}
        />
      </FixedNow.Provider>
    </section>
  );
}

/** The gallery's time now: two days after its paused board was paused. */
const GALLERY_NOW = Date.parse('2026-01-08T09:00:00.000Z');

/** A paused board, and the agents its pause rested. */
const PAUSED = board('brd-triage', 'Linear triage', blue!, { pausedAt: '2026-01-06T09:00:00.000Z' });
const RESTED: readonly Agent[] = ['r1', 'r2', 'r3', 'r4'].map((id) => ({ ...galleryAgent('hibernated'), sessionId: id, boardId: PAUSED.id }));

/**
 * Pause board…'s confirm, drawn open in place: a busy board (agents that pause now, one mid-turn, one waiting on you,
 * clocks that hold) and a quiet one with no agent awake. Then the paused board's bar, and the top bar's island with its
 * Paused pill after the board's name.
 */
export function PauseBoardGallery() {
  return (
    <section className="boards-gallery" data-testid="pause-board-gallery" aria-label="Pausing a board">
      <FixedNow.Provider value={GALLERY_NOW}>
        <div className="boards-gallery-sheet">
          <PauseBoardDialog inline board={GALLERY_BOARDS[0]!} preview={{ pausesNow: 3, midTurn: 1, waitingOnYou: 1, clocks: 2 }} onClose={noop} />
        </div>
        <div className="boards-gallery-sheet">
          <PauseBoardDialog inline board={GALLERY_BOARDS[4]!} preview={{ pausesNow: 0, midTurn: 0, waitingOnYou: 0, clocks: 0 }} onClose={noop} />
        </div>
        <div className="pause-board-gallery-paused">
          <PausedBar board={PAUSED} agents={RESTED} clocks={2} onResume={quiet} />
          {/* The pill where the top bar has it: after the board's name, in its island. */}
          <Island className="board-menu" aria-label="Top bar">
            <BrandMark className="board-menu-logo" />
            <Button size="sm" variant="ghost" className="board-menu-board" trailingIcon={<ChevronDown aria-hidden />}>
              <BoardDot board={PAUSED} />
              <span className="board-menu-title">{PAUSED.name}</span>
            </Button>
            <PausedPill board={PAUSED} />
          </Island>
        </div>
      </FixedNow.Provider>
    </section>
  );
}

/** A board with agents on it, and the boards its delete can move them to: Payments was used last. */
const RECIPES = board('brd-recipes', 'Recipes app', green!);
const DELETE_BOARDS: readonly Board[] = [RECIPES, ...GALLERY_BOARDS.map((each) => (each.id === 'brd-payments' ? { ...each, lastOpenedAt: '2026-01-06T09:00:00.000Z' } : each))];

/** The same, where the board used last has a long name: the Move button cuts it short so the foot stays on one row. */
const LONG = board('brd-platform', 'Payments platform rebuild 2026', amber!, { lastOpenedAt: '2026-01-07T09:00:00.000Z' });
const DELETE_BOARDS_LONG: readonly Board[] = [...DELETE_BOARDS, LONG];

/**
 * Delete…'s confirm, drawn open in place: a board with live agents, asking to move them to the board used last or close
 * them, once with a short name and once with a long one; and a board with only notes, deleted plainly.
 */
export function DeleteBoardGallery() {
  return (
    <section className="boards-gallery" data-testid="delete-board-gallery" aria-label="Deleting a board">
      <div className="boards-gallery-sheet boards-gallery-sheet-wide">
        <DeleteBoardDialog
          inline
          board={RECIPES}
          boards={DELETE_BOARDS}
          agents={[]}
          shells={[]}
          zones={[]}
          contents={{ agents: 3, live: 3, shells: 1, zones: 0, items: 5, notesOnly: true }}
          onClose={noop}
        />
      </div>
      <div className="boards-gallery-sheet boards-gallery-sheet-wide">
        <DeleteBoardDialog
          inline
          board={RECIPES}
          boards={DELETE_BOARDS_LONG}
          agents={[]}
          shells={[]}
          zones={[]}
          contents={{ agents: 2, live: 2, shells: 0, zones: 0, items: 0, notesOnly: false }}
          onClose={noop}
        />
      </div>
      <div className="boards-gallery-sheet">
        <DeleteBoardDialog
          inline
          board={GALLERY_BOARDS[4]!}
          boards={DELETE_BOARDS}
          agents={[]}
          shells={[]}
          zones={[]}
          contents={{ agents: 0, live: 0, shells: 0, zones: 0, items: 4, notesOnly: true }}
          onClose={noop}
        />
      </div>
    </section>
  );
}

/** Two crew prefabs for New board's list: only the name and icon show. */
const NEW_BOARD_PREFABS = [{ name: 'Implementer + reviewer', icon: '🛠️' }, { name: 'Triage crew', icon: '🧭' }] as LibraryPrefab[];

/**
 * New board: as it opens (no repo, so it starts empty with nothing on it, its colour the next no board has), and filled
 * in (a repo picked, its name typed over the repo's, starting from a crew prefab).
 */
export function NewBoardGallery() {
  const opened = newBoardDraft(GALLERY_BOARDS);
  const filled = { ...withName(withPlace(opened, { path: '/code/jarvis-site', repoRoot: '/code/jarvis-site' }), 'Website'), start: { kind: 'prefab', prefab: 'Implementer + reviewer' } } satisfies NewBoardDraft;
  return (
    <section className="boards-gallery" data-testid="new-board-gallery" aria-label="Making a board">
      <div className="boards-gallery-sheet">
        <NewBoardDialog inline boards={GALLERY_BOARDS} draft={opened} prefabs={NEW_BOARD_PREFABS} onMade={noop} onClose={noop} />
      </div>
      <div className="boards-gallery-sheet">
        <NewBoardDialog inline boards={GALLERY_BOARDS} draft={filled} prefabs={NEW_BOARD_PREFABS} onMade={noop} onClose={noop} />
      </div>
    </section>
  );
}
