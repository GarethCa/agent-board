import type { Agent, AgentState, BoardItem, PullRequest, HuddleWatch, HuddleWatchNews } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { Smartphone } from 'lucide-react';
import { useMemo } from 'react';
import { HybridTile } from './HybridTile';
import { PortholeTile } from './PortholeTile';
import { ShelfTile } from './ShelfTile';
import { AgentViewTabs } from './agent-view/AgentViewTabs';
import { popUpRow } from './agent-popup';
import { soloRow } from './popup-tab-row';
import { tokenNumber } from '../theme';
import { PopoverPreview } from '../ui';
import { SimulatorAwayPane, SimulatorPane } from '../session/SimulatorTab';
import { livePhone, NOW, viewOnlyPhone } from './items/SimulatorGallery';
import type { SimulatorScreenView } from './items/SimulatorScreen';
import { GivenSimulatorsOnBoard } from './items/simulators-on-board';
import { FixedNow } from '../inbox/use-now';
import { Composer } from '../session/Composer';
import { newStickyData } from './items/StickyNode';
import { HuddleBoard } from './HuddleBoard';
import { ExpandedMember } from './ExpandedTile';
import { galleryAgent } from './TileGallery';
import { WatchesSheet } from './HuddleWatches';
import { HuddleViewsContext } from './tile';

const AT = '2026-01-01T00:00:00.000Z';

const line = (summary: string): Agent['status'] => ({ summary, progress: null, updatedAt: AT, setBy: null });
const pr = (number: number, state: PullRequest['state'], checks: PullRequest['checks'] = 'passing'): PullRequest => ({ number, title: 'Watch settings', url: '', state, checks });

const chat = (id: string, state: AgentState, fields: Partial<Agent> = {}): Agent => ({
  ...galleryAgent(state),
  sessionId: id,
  name: 'ACME-726',
  huddleChat: true,
  issue: { provider: 'linear', id: 'ACME-726', title: 'Watch settings for a zone', url: '' },
  subagents: [],
  pullRequests: [],
  ...fields,
});

const helper = (huddle: string, id: string, name: string, state: AgentState, fields: Partial<Agent> = {}): Agent => ({
  ...galleryAgent(state),
  sessionId: `${huddle}-${id}`,
  name,
  huddle,
  ledBy: huddle,
  spawnedBy: huddle,
  subagents: [],
  pullRequests: [],
  ...fields,
});

const crew = (huddle: string, states: [AgentState, AgentState, AgentState], fields: Partial<Agent>[] = []): Agent[] => [
  helper(huddle, 'design', 'Designer', states[0], { role: 'custom', roleName: 'designer', ...(states[0] === 'done' ? { endedAt: AT } : {}), ...fields[0] }),
  helper(huddle, 'build', 'Builder', states[1], { role: 'implementer', ...fields[1] }),
  helper(huddle, 'review', 'Reviewer', states[2], { role: 'reviewer', reviewOf: `${huddle}-build`, ...fields[2] }),
];

const subagent = (id: string, type: string, state: Agent['subagents'][number]['state'] = 'running'): Agent['subagents'][number] => ({ id, type, state, startedAt: AT, endedAt: null, result: null });

const ready = { category: 'ready-for-review' as const, label: null, waitingOn: null, setAt: AT, setBy: null };
const ask = { question: 'Retry the flaky check for two minutes or five?', options: [], at: AT } as unknown as Agent['ask'];

const tileOnly = { tile: true, chat: false };
const toChat = { tile: true, chat: true };
const seen: NonNullable<HuddleWatch['seen']> = {
  lastReview: { by: 'sam', state: 'COMMENTED', at: AT },
  approvals: { by: [], decision: 'REVIEW_REQUIRED' },
  merge: { state: 'open', mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED' },
  checks: { state: 'passing', passing: 2, total: 2 },
};
const watch = (settings: Partial<HuddleWatch['settings']>, fields: Partial<HuddleWatch> = {}): HuddleWatch => ({
  settings: { reviews: { tile: false, chat: false }, approvals: { tile: false, chat: false }, merge: { tile: false, chat: false }, checks: { tile: false, chat: false }, everyMinutes: 5, nextRound: true, ...settings },
  pullRequest: { repo: 'acme/app', number: 648, url: '', state: 'open' },
  seen,
  news: [],
  ask: null,
  checkedAt: AT,
  problem: null,
  ...fields,
});
const news = (kind: HuddleWatchNews['kind'], text: string, by: string | null = null): HuddleWatchNews => ({ kind, text, at: AT, by });
const watchedPr = [pr(648, 'open')];

/** A huddle in each of its looks at rest, by the name its screenshot takes. */
export const HUDDLES: Record<string, { chat: Agent; helpers: Agent[] }> = {
  'at-rest': {
    // Its reviews watch is grey, which Simplified hides; its checks are green.
    chat: chat('huddle-rest', 'running', { status: line('Builder is adding the watch settings; the design is done.'), pullRequests: watchedPr, watch: watch({ reviews: tileOnly, checks: tileOnly }) }),
    helpers: crew('huddle-rest', ['done', 'running', 'idle']),
  },
  'needs-you': {
    chat: chat('huddle-you', 'running', { status: line('Waiting on the builder') }),
    helpers: crew('huddle-you', ['done', 'waiting', 'idle'], [{}, { ask, lastMessage: 'Retry the flaky check for two minutes or five?' }]),
  },
  'ready-to-merge': {
    chat: chat('huddle-merge', 'idle', { workCategory: ready, status: line('Approved, and its checks pass.'), pullRequests: [pr(647, 'open')] }),
    helpers: crew('huddle-merge', ['done', 'done', 'done'], [{}, { endedAt: AT }, { endedAt: AT }]),
  },
  merged: {
    chat: chat('huddle-merged', 'idle', { pullRequests: [pr(645, 'merged')] }),
    helpers: crew('huddle-merged', ['done', 'done', 'done'], [{}, { endedAt: AT }, { endedAt: AT }]),
  },
  // Its chat alone, before it starts a helper: nothing perched.
  'no-helpers': {
    chat: chat('huddle-alone', 'running', { status: line('Reading the issue before it starts its helpers.') }),
    helpers: [],
  },
  // Six helpers: the one that failed and three more lead the top edge, the rest in its "+N".
  'six-helpers': {
    chat: chat('huddle-six', 'running', { status: line('Two builders and a tester at work; the fixer stopped.') }),
    helpers: [
      ...crew('huddle-six', ['done', 'running', 'idle']),
      helper('huddle-six', 'test', 'Tester', 'running', { role: 'custom', roleName: 'tester', harness: 'codex' }),
      helper('huddle-six', 'docs', 'Docs writer', 'idle', { role: 'custom', roleName: 'docs writer' }),
      helper('huddle-six', 'fix', 'Fixer', 'failed', { role: 'implementer' }),
    ],
  },
  // One helper, its reviewer, perched alone on the card's top edge.
  'one-helper': {
    chat: chat('huddle-one', 'idle', { status: line('The reviewer is reading the change.') }),
    helpers: [helper('huddle-one', 'review', 'Reviewer', 'running', { role: 'reviewer' })],
  },
  // Two helpers: the builder that needs you leads, then the reviewer.
  'two-helpers': {
    chat: chat('huddle-two', 'idle', { status: line('Waiting on the builder') }),
    helpers: [helper('huddle-two', 'review', 'Reviewer', 'idle', { role: 'reviewer' }), helper('huddle-two', 'build', 'Builder', 'waiting', { role: 'implementer', ask })],
  },
  // Two helpers, then three of its chat's four subagents beside them, the fourth past the edge's room in a "+1".
  'helpers-and-subagents': {
    chat: chat('huddle-subagents', 'running', {
      status: line('Searching the code while its helpers work.'),
      subagents: [subagent('explore-1', 'Explore'), subagent('explore-2', 'Explore', 'thinking'), subagent('plan', 'Plan'), subagent('general', 'general-purpose')],
    }),
    helpers: [helper('huddle-subagents', 'build', 'Builder', 'running', { role: 'implementer' }), helper('huddle-subagents', 'review', 'Reviewer', 'idle', { role: 'reviewer' })],
  },
};

/** Every huddle here as a card, whatever Settings says they open as. */
const AS_CARDS = Object.fromEntries(Object.values(HUDDLES).map(({ chat: each }) => [`agent:${each.sessionId}`, 'card' as const]));

/** Huddles at rest, needing the user, ready to merge and merged, then with no helpers, six, one, two, and helpers beside subagents: the gallery shows them, in either design. */
export function HuddleGallery() {
  return (
    <HuddleViewsContext value={AS_CARDS}>
      <div className="tile-gallery" data-testid="huddle-gallery">
        {Object.entries(HUDDLES).map(([name, { chat: shown, helpers }]) => (
          <div key={name} style={AGENT_TILE_SIZE} data-testid={`huddle-${name}`}>
            <HybridTile id={`agent:${shown.sessionId}`} tile={{ label: shown.name, harness: shown.harness, agent: shown, helpers }} />
          </div>
        ))}
      </div>
    </HuddleViewsContext>
  );
}

/** A minute ago: later than a gallery agent's own time, so a reviewer here started working after its chat. */
const LATER = new Date(Date.now() - 60_000).toISOString();
const reviewer = (huddle: string, state: AgentState, fields: Partial<Agent> = {}): Agent =>
  helper(huddle, 'review', 'Reviewer', state, { role: 'reviewer', reviewOf: huddle, stateSince: LATER, ...fields });

/** A huddle's card by what its crew does, by the name its screenshot takes: the word says who, the robot is who it speaks for. */
export const CREW_STATES: Record<string, { chat: Agent; helpers: Agent[] }> = {
  // Its chat paused, its reviewer at work: it works, and doesn't frost.
  'builder-rests': {
    chat: chat('crew-rests', 'hibernated', { status: line('Added the zone watch settings and opened #648.'), pullRequests: watchedPr }),
    helpers: [reviewer('crew-rests', 'running', { status: line('Reading the diff: 4 of 9 files') })],
  },
  // Both at work: it counts them, with the line of the one that started last.
  'both-work': {
    chat: chat('crew-both', 'running', { status: line('Fixing the two findings from round 1') }),
    helpers: [reviewer('crew-both', 'running', { status: line('Re-checking the retry logic') })],
  },
  // Its whole crew paused: Paused, and frosted.
  'all-paused': {
    chat: chat('crew-paused', 'hibernated', { status: line('Fixed both findings; waiting on round 2.') }),
    helpers: [reviewer('crew-paused', 'hibernated', { status: line('Round 1 sent: two findings') })],
  },
  // Its reviewer asks: who asks, and what.
  'reviewer-asks': {
    chat: chat('crew-asks', 'running', { status: line('Fixing the two findings from round 1') }),
    helpers: [reviewer('crew-asks', 'waiting', { ask, lastMessage: 'Retry the flaky check for two minutes or five?' })],
  },
};

const CREW_AS_CARDS = Object.fromEntries(Object.values(CREW_STATES).map(({ chat: each }) => [`agent:${each.sessionId}`, 'card' as const]));

/** A huddle's card while its reviewer works and its chat rests, while both work, all paused, and while its reviewer asks. */
export function HuddleCrewGallery() {
  return (
    <HuddleViewsContext value={CREW_AS_CARDS}>
      <div className="tile-gallery" data-testid="huddle-crew-gallery">
        {Object.entries(CREW_STATES).map(([name, { chat: shown, helpers }]) => (
          <div key={name} style={AGENT_TILE_SIZE} data-testid={`crew-${name}`}>
            <HybridTile id={`agent:${shown.sessionId}`} tile={{ label: shown.name, harness: shown.harness, agent: shown, helpers }} />
          </div>
        ))}
      </div>
    </HuddleViewsContext>
  );
}

/** A huddle with its watches on, by the name its screenshot takes. */
export const WATCHED: Record<string, { chat: Agent; helpers: Agent[] }> = {
  // Tell chat off: the review is the user's to read, the huddle's one ask.
  'new-review': {
    chat: chat('watch-review', 'running', {
      chatKind: 'lead',
      status: line('Builder is adding the retries.'),
      pullRequests: watchedPr,
      watch: watch({ reviews: tileOnly, checks: tileOnly }, { news: [news('reviews', 'sam reviewed', 'sam')], ask: 'new-review' }),
    }),
    helpers: crew('watch-review', ['done', 'running', 'idle']),
  },
  // Tell chat on: its chat has the news, so the tile keeps its chat's line and its icons their own colour.
  'told-chat': {
    chat: chat('watch-told', 'running', {
      chatKind: 'lead',
      status: line('Answering sam’s review: capping the retries.'),
      pullRequests: watchedPr,
      watch: watch({ reviews: toChat, checks: tileOnly }, { news: [news('reviews', 'sam reviewed', 'sam')] }),
    }),
    helpers: crew('watch-told', ['done', 'running', 'idle']),
  },
  // Checks failing, with nothing else to ask: a quiet line and a quiet Read.
  'checks-failing': {
    chat: chat('watch-checks', 'idle', {
      chatKind: 'lead',
      status: null,
      lastMessage: null,
      pullRequests: [pr(648, 'open', 'failing')],
      watch: watch(
        { reviews: tileOnly, merge: tileOnly, checks: tileOnly },
        { seen: { ...seen, checks: { state: 'failing', passing: 1, total: 3 } }, news: [news('checks', 'Checks failing: 1 of 3 passing')] },
      ),
    }),
    helpers: crew('watch-checks', ['done', 'done', 'idle'], [{}, { endedAt: AT }]),
  },
  // All four on, each with something to say, beside the chat that builds: a review to read, approved, a conflict and
  // checks failing, in icons alone.
  crowded: {
    chat: chat('watch-crowded', 'running', {
      status: line('Fixing the conflict.'),
      pullRequests: [pr(648, 'open', 'failing')],
      watch: watch(
        { reviews: tileOnly, approvals: tileOnly, merge: tileOnly, checks: tileOnly },
        {
          seen: { ...seen, approvals: { by: ['sam'], decision: 'APPROVED' }, merge: { state: 'open', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, checks: { state: 'failing', passing: 1, total: 3 } },
          news: [news('reviews', 'priya requested changes', 'priya')],
          ask: 'new-review',
        },
      ),
    }),
    // The chat builds: no builder among its helpers, and its builds mark keeps its hammer alone beside the watches.
    helpers: crew('watch-crowded', ['done', 'running', 'running']).filter((each) => each.role !== 'implementer'),
  },
};

const SHEET = WATCHED['new-review']!.chat.watch!;

/** Huddles with their watches on, and the Watches menu open: the gallery shows them. */
export function HuddleWatchGallery() {
  return (
    <div className="tile-gallery" data-testid="huddle-watch-gallery">
      {Object.entries(WATCHED).map(([name, { chat: shown, helpers }]) => (
        <div key={name} style={AGENT_TILE_SIZE} data-testid={`huddle-watch-${name}`}>
          <HybridTile id={`agent:${shown.sessionId}`} tile={{ label: shown.name, harness: shown.harness, agent: shown, helpers }} />
        </div>
      ))}
      <PopoverPreview className="huddle-watches-popover" aria-label="What ACME-726 watches">
        <WatchesSheet name="ACME-726" watch={SHEET} onChange={() => {}} onRead={() => {}} />
      </PopoverPreview>
    </div>
  );
}

/** A huddle's own board, zoomed into: its chat and helpers as tiles, one helper placed by hand, a note beside them. */
const ZOOMED = {
  chat: chat('huddle-board', 'running', {
    status: line('I’ve given sam’s three comments to the builder.'),
    pullRequests: watchedPr,
    watch: watch({ reviews: tileOnly, checks: tileOnly }, { news: [news('reviews', 'sam reviewed', 'sam')] }),
  }),
  helpers: crew('huddle-board', ['done', 'running', 'idle'], [{ status: line('Mock published') }, { status: line('Answering sam’s 3 comments'), huddlePlace: { x: 330, y: 150 } }, {}]),
};
const ZOOMED_NOTE: BoardItem = {
  id: 'huddle-board-note',
  kind: 'sticky',
  zoneId: null,
  huddle: 'huddle-board',
  boardId: 'brd_gallery',
  x: 0,
  y: 200,
  width: 200,
  height: 160,
  z: 1,
  rotation: 0,
  data: { ...newStickyData(), text: 'sam: make the dot 8 px on dark.' },
  createdAt: AT,
  updatedAt: AT,
};
const ZOOMED_AGENTS = [ZOOMED.chat, ...ZOOMED.helpers];
const ZOOMED_ITEMS = [ZOOMED_NOTE];
const NO_ERROR = () => () => {};

/** A huddle's own board, zoomed into, under its breadcrumb (from a board named My board) and its watches' news; or as its pop-up's Board tab draws it. */
export function HuddleBoardGallery({ inPopUp = false }: { inPopUp?: boolean }) {
  const desk = useMemo(() => ({ gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') }), []);
  return (
    <div className="huddle-board-gallery" data-testid="huddle-board-gallery">
      <HuddleBoard chatId={ZOOMED.chat.sessionId} boardName="My board" agents={ZOOMED_AGENTS} onLeave={() => {}} onOpenAgent={() => {}} onError={NO_ERROR} desk={desk} shownItems={ZOOMED_ITEMS} inPopUp={inPopUp} expandedMember={ExpandedMember} />
    </div>
  );
}

/** The same board with its Builder expanded in place: grown where it stood, the others pushed aside. */
export function HuddleBoardExpandedGallery() {
  const desk = useMemo(() => ({ gap: tokenNumber('--desk-dot-gap'), size: tokenNumber('--desk-dot-size') }), []);
  return (
    <div className="huddle-board-gallery" data-testid="huddle-board-expanded-gallery">
      <HuddleBoard
        chatId={ZOOMED.chat.sessionId}
        agents={ZOOMED_AGENTS}
        onLeave={() => {}}
        onOpenAgent={() => {}}
        onError={NO_ERROR}
        desk={desk}
        shownItems={ZOOMED_ITEMS}
        inPopUp
        expanded={ZOOMED.helpers[1]!.sessionId}
        expandedMember={ExpandedMember}
      />
    </div>
  );
}

const ROW = HUDDLES['needs-you']!;
const ROW_VIEWS = [{ key: 'board', label: 'Board' }] as const;
const ROW_TABS = popUpRow(ROW.chat, ROW.helpers, ROW_VIEWS, { everyHelper: true });
const REVIEWER = ROW.helpers[2]!.sessionId;
/** Wide enough for the whole row; and narrow enough that it folds, but holds the Board, the amber tab and the one on. */
const ROW_WIDE = { width: 960 };
const ROW_NARROW = { width: 560 };
const nothing = () => {};

/**
 * A huddle pop-up's one row of tabs: its Board, its chat, then a tab for each helper, the live ones first with no × and
 * the ended designer last; the reviewer's on, the chat marked as the one it came from, the builder
 * amber as it asks; then the same row folded into "+n".
 */
export function HuddlePopupRowGallery() {
  const row = (testId: string, size: { width: number }) => (
    <div style={size} data-testid={testId}>
      <AgentViewTabs
        row={ROW_TABS}
        active={REVIEWER}
        from={ROW.chat.sessionId}
        nodeId={`agent:${ROW.chat.sessionId}`}
        views={ROW_VIEWS}
        open={['board']}
        // As the app names it: a chat with helpers beside it is drawn as an agent, not as its view.
        ownLabel={soloRow(ROW_TABS, 'chat').ownLabel}
        label="The huddle's views, chat and helpers"
        onSelect={nothing}
        onClose={nothing}
        onMove={nothing}
        onOpenWindow={nothing}
      />
    </div>
  );
  return (
    <div className="tile-gallery" data-testid="huddle-popup-row-gallery">
      {row('huddle-popup-row-wide', ROW_WIDE)}
      {row('huddle-popup-row-narrow', ROW_NARROW)}
    </div>
  );
}

/** A huddle with its phone on the board, its name not its ticket's, so its tile's foot has its issue and pull request too. */
const PHONE_OUT = chat('huddle-phone-out', 'running', { name: 'Sign-in on the phone', status: line('Trying the new sign-in on the phone.'), pullRequests: watchedPr });
const PHONE_TAB = { id: 'simulator:pro', label: 'iPhone 17 Pro', icon: <Smartphone />, live: true, closable: true, closeHint: 'Close the tab' };

/**
 * A huddle's simulator as a tab of its pop-up: alone, filling it; split beside the chat with the keyboard in its pane;
 * split and in use, taking taps and typing; alone, view only; and on the board, its tab dimmed, with its device on and off. The message box is
 * under both panes, as in the app. Then its huddle's Porthole and Shelf tiles while it is on the board, with an issue and a pull request to fold before its icon.
 */
export function HuddleSimulatorGallery() {
  const popUp = (testId: string, view: SimulatorScreenView | 'away' | 'away-off', split: boolean) => (
    <div className="gallery-simulator-popup" data-testid={testId}>
      <AgentViewTabs
        row={ROW_TABS}
        simulators={[typeof view === 'string' ? { ...PHONE_TAB, live: false, away: true } : PHONE_TAB]}
        active={PHONE_TAB.id}
        from={ROW.chat.sessionId}
        nodeId={`agent:${ROW.chat.sessionId}`}
        views={ROW_VIEWS}
        open={['board']}
        ownLabel={soloRow(ROW_TABS, 'chat').ownLabel}
        label="The huddle's views, chat, helpers and simulator"
        onSelect={nothing}
        onClose={nothing}
        onMove={nothing}
        onOpenWindow={nothing}
      />
      <div className="gallery-simulator-window" data-surface="window">
        <div className="gallery-simulator-panes">
          {split && (
            <div className="session-chat-view gallery-simulator-chat" data-chat-theme="match">
              Its chat
            </div>
          )}
          {typeof view === 'string' ? (
            <SimulatorAwayPane name={PHONE_TAB.label} off={view === 'away-off'} onShow={nothing} onBringBack={nothing} />
          ) : (
            <SimulatorPane label={PHONE_TAB.label} driver="Builder" split={split} focused={split} onSplit={nothing} onUnsplit={nothing} onPutOnBoard={nothing} view={view} />
          )}
        </div>
        <Composer agent={ROW.chat} chatTheme="match" acrossPanes={split} />
      </div>
    </div>
  );
  return (
    <FixedNow.Provider value={NOW}>
      <div className="tile-gallery" data-testid="huddle-simulator-gallery">
        {popUp('huddle-simulator-alone', livePhone(false), false)}
        {popUp('huddle-simulator-split', livePhone(false), true)}
        {popUp('huddle-simulator-using', livePhone(true), true)}
        {popUp('huddle-simulator-view-only', viewOnlyPhone(), false)}
        {popUp('huddle-simulator-away', 'away', false)}
        {popUp('huddle-simulator-away-off', 'away-off', false)}
        <GivenSimulatorsOnBoard value={[{ itemId: 'phone', udid: 'pro', deviceName: PHONE_TAB.label, huddle: PHONE_OUT.sessionId }]}>
          <div className="gallery-simulator-tiles" data-testid="huddle-simulator-chip">
            {[PortholeTile, ShelfTile].map((Tile) => (
              <div key={Tile.name} style={AGENT_TILE_SIZE}>
                <Tile id={`agent:${PHONE_OUT.sessionId}`} selected={false} agent={PHONE_OUT} helpers={crew(PHONE_OUT.sessionId, ['done', 'running', 'idle'])} />
              </div>
            ))}
          </div>
        </GivenSimulatorsOnBoard>
      </div>
    </FixedNow.Provider>
  );
}
