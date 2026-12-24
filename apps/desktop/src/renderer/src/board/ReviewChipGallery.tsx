import type { Agent, FindingSeverity, ReviewPage, ReviewPress, ReviewRound, ReviewVerdict } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { useSimplified } from '../design';
import { GivenReviewPages } from '../review/ReviewPagesProvider';
import { GivenReviews } from '../review/ReviewsProvider';
import { CalmTile } from './CalmTile';
import { HybridTile } from './HybridTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { galleryAgent } from './TileGallery';
import { TileShowsOverride } from './view-settings';

const AT = '2026-01-01T00:00:00.000Z';

const page = (verdict: ReviewVerdict, severities: readonly FindingSeverity[], press?: Pick<ReviewPress, 'state' | 'reply'>): Omit<ReviewPage, 'sessionId'> => ({
  pr: 'acme/app#43',
  verdict,
  round: 1,
  tabs: [{ name: 'Findings', icon: 'bug', blocks: [{ kind: 'findings', title: null, icon: null, items: severities.map((severity, at) => ({ id: `f${at}`, severity, title: 'Charged twice', file: 'src/charge.ts', line: 88, why: 'A retry charges again.', code: null, buttons: [] })) }] }],
  buttons: [],
  writtenAt: AT,
  commit: null,
  presses: press === undefined ? [] : [{ id: 'aaaaaaaa', buttonId: 'post', findingId: null, label: 'Post it', note: null, at: AT, ...press }],
});
const replied = (text: string, ok = true) => ({ state: 'answered', reply: { ok, text, at: AT, link: null } }) as const;

/** What a review's chip can say: a verdict with and without findings, a press sent, one done, one that failed, and an answer too long for it. */
const REVIEW_CHIPS: Record<string, Omit<ReviewPage, 'sessionId'>> = {
  changes: page('changes', ['blocker', 'major', 'major']),
  approve: page('approve', []),
  comment: page('comment', ['minor', 'minor']),
  sent: page('changes', ['blocker'], { state: 'sent', reply: null }),
  posted: page('approve', [], replied('posted')),
  failed: page('changes', ['blocker'], replied('no access', false)),
  long: page('changes', ['blocker'], replied('posted three comments and asked for changes')),
};

const agentOf = (key: string): Agent => ({
  ...galleryAgent('idle'),
  sessionId: `review-chip-${key}`,
  name: 'Review the retry',
  description: 'Review the retry',
  lastMessage: null,
  pullRequests: [{ number: 43, title: 'Retry a failed charge', url: '', state: 'open', checks: 'passing' }],
});

/** A tile with its chips shown, whose agent wrote a review and has had its own work reviewed twice: both chips, on a wide tile and one as narrow as a tile starts. */
const REVIEWED = 'review-chip-changes';
const REVIEWED_WIDTHS = [AGENT_TILE_SIZE.width * 2, AGENT_TILE_SIZE.width];
const ROUND: ReviewRound = { id: 'review-chip-round', implementer: REVIEWED, round: 2, reviewer: null, head: null, status: 'ready', doc: 'Verdict: Approve', failedBecause: null, createdAt: AT, finishedAt: AT, sentAt: null, dismissedAt: null };

/** An agent that wrote a review and waits on you, under a name of two lines: its state shows whole, whatever its verdict gives up. */
const WAITS = 'review-chip-waits';
const WAITING: Agent = {
  ...agentOf('waits'),
  ...galleryAgent('needs-permission'),
  sessionId: WAITS,
  name: 'Review the retry of a failed charge and its refund',
  pullRequests: agentOf('waits').pullRequests,
};

/**
 * Each chip on an agent's tile, beside its pull request's, in every tile the window's design has. Simplified's each have a
 * wide one too, with room for all it says, and one that waits on you.
 */
export function ReviewChipGallery() {
  const simplified = useSimplified();
  const tiles = Object.keys(REVIEW_CHIPS).map((key) => ({ id: `review-chip-${key}`, agent: agentOf(key) }));
  return (
    <GivenReviewPages pages={[...Object.entries(REVIEW_CHIPS).map(([key, each]) => ({ ...each, sessionId: `review-chip-${key}` })), { ...REVIEW_CHIPS.changes!, sessionId: WAITS }]}>
      <div className="tile-gallery" data-testid="review-chip-gallery">
        {!simplified &&
          tiles.map(({ id, agent }) => (
            <div key={id} style={AGENT_TILE_SIZE}>
              <HybridTile id={id} tile={{ label: agent.name, harness: agent.harness, agent }} />
            </div>
          ))}
        {!simplified && (
          <GivenReviews rounds={[ROUND]}>
            <TileShowsOverride value={{ chips: true }}>
              {REVIEWED_WIDTHS.map((width) => (
                <div key={width} style={{ ...AGENT_TILE_SIZE, width }}>
                  <HybridTile id={REVIEWED} tile={{ label: 'Review the retry', harness: 'claude', agent: agentOf('changes') }} />
                </div>
              ))}
            </TileShowsOverride>
          </GivenReviews>
        )}
        {simplified &&
          [PortholeTile, ShelfTile, CalmTile].flatMap((Tile, at) => [
            ...tiles.map(({ id, agent }) => (
              <div key={`${at}-${id}`} style={AGENT_TILE_SIZE}>
                <Tile id={id} selected={false} agent={agent} />
              </div>
            )),
            <div key={`${at}-wide`} style={{ ...AGENT_TILE_SIZE, width: AGENT_TILE_SIZE.width * 2 }}>
              <Tile id={REVIEWED} selected={false} agent={agentOf('changes')} />
            </div>,
            <div key={`${at}-waits`} style={AGENT_TILE_SIZE}>
              <Tile id={WAITS} selected={false} agent={WAITING} />
            </div>,
          ])}
      </div>
    </GivenReviewPages>
  );
}
