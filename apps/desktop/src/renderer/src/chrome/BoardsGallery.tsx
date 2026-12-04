import { ZONE_COLORS, type Agent, type AgentState, type Board, type Zone } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { PopoverPreview } from '../ui';
import { BoardSettingsDialog } from './BoardSettingsDialog';
import { BoardsHome } from './BoardsHome';
import { BoardsSection } from './BoardsSection';
import { DeleteBoardDialog } from './DeleteBoardDialog';

const noop = () => undefined;
const quiet = () => Promise.resolve();

const [blue, green, amber, , violet, , , , , , , , , brown] = ZONE_COLORS;

const board = (id: string, name: string, color: string, extra: Partial<Board> = {}): Board => ({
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

/** A board of each kind the Boards section draws: the one shown, one with agents waiting, a muted one, a paused one. */
const GALLERY_BOARDS: readonly Board[] = [
  board('brd-payments', 'Payments', amber!, { defaultRepo: '/Users/me/code/checkout-service' }),
  board('brd-infra', 'Infrastructure migrations for the second quarter', blue!, { icon: '🛠' }),
  board('brd-docs', 'Docs', green!, { muted: true }),
  board('brd-design', 'Design review', violet!, { pausedAt: '2026-01-06T09:00:00.000Z' }),
  board('brd-scratch', 'Scratch', brown!),
];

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
 * agents that need you, a muted one (its count grey), a paused one and a long name. Then a board's settings sheet, with
 * a default repo and folder.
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
              counts={COUNTS}
              onOpen={noop}
              onRename={quiet}
              onMute={noop}
              onReorder={noop}
              onPause={noop}
              onSettings={noop}
              onDelete={noop}
              onNew={noop}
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
        onClose={noop}
      />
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
