import { ZONE_COLORS, type Board, type NeedsYouKind } from '@agent-board/daemon/protocol';
import type { BoardNeeds } from '../../../shared/needs-you-boards';
import { galleryAgent } from '../board/TileGallery';
import { PopoverPreview } from '../ui';
import { ElsewhereButton, ElsewhereList, inboxTitle, OtherBoardsGroup } from './OtherBoards';

const noop = () => undefined;

const [blue, green, amber] = ZONE_COLORS;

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

const waiting = (sessionId: string, name: string, kind: NeedsYouKind) => ({
  agent: { ...galleryAgent('waiting'), sessionId, name },
  kind,
  since: '2026-01-05T09:00:00.000Z',
});

/** Two other boards with agents waiting, the second with several, then a muted one. */
const ELSEWHERE: readonly BoardNeeds[] = [
  { board: board('brd-website', 'Website', blue!), waiting: [waiting('g-footer', 'Site footer fix', 'asks')] },
  {
    board: board('brd-mobile', 'Mobile app', amber!),
    waiting: [waiting('g-push', 'Push notifications', 'permission'), waiting('g-review', 'Reviewer', 'flagged')],
  },
  { board: board('brd-recipes', 'Recipes app', green!, { muted: true }), waiting: [waiting('g-import', 'Import recipes', 'turn')] },
];

/**
 * Needs you across boards: "+3 elsewhere" as it sits beside the pill, the list it opens (each board's waiting agents
 * under it, the muted board last and grey), and the inbox's Other boards group unfolded.
 */
export function ElsewhereGallery() {
  return (
    <section className="boards-gallery" data-testid="elsewhere-gallery" aria-label="Needs you on other boards">
      <ElsewhereButton elsewhere={ELSEWHERE} count={3} onOpen={noop} />
      <PopoverPreview className="elsewhere-popover" aria-label="Needs you on other boards">
        <ElsewhereList elsewhere={ELSEWHERE} onOpen={noop} />
      </PopoverPreview>
      <PopoverPreview className="needs-you-popover" aria-label="Needs you">
        <section className="inbox" aria-label="Needs you">
          <header className="inbox-head">
            <h2>{inboxTitle('Payments')}</h2>
          </header>
          <OtherBoardsGroup elsewhere={ELSEWHERE} count={3} onOpenBoard={noop} initiallyOpen />
        </section>
      </PopoverPreview>
    </section>
  );
}
