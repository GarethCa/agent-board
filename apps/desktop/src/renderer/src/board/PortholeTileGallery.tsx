import type { ReactNode } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { GLANCE_STATES, type GlanceState } from './glance-tile';
import { PortholeTile } from './PortholeTile';
import type { TileData } from './tile';
import { galleryAgent, JUST_NOW } from './TileGallery';

const AT = '2026-01-01T00:00:00.000Z';

const line = (summary: string, progress: number | null = null): Agent['status'] => ({ summary, progress, updatedAt: AT, setBy: null });
const ISSUE: Agent['issue'] = { provider: 'linear', id: 'ACME-18', title: 'Workbench light theme and brand assets', url: '' };
const PR = (state: 'open' | 'merged', checks: 'passing' | 'pending'): Agent['pullRequests'][number] => ({ number: 43, title: 'Fix the login redirect', url: '', state, checks });

/** An agent in each glance state, with the ticket, pull request and line that state's tile would carry. */
export const PORTHOLE_TILES: Record<GlanceState, { agent: Agent; implementer?: TileData['implementer'] }> = {
  working: { agent: { ...galleryAgent('running'), name: 'Fix login redirect', issue: ISSUE, pullRequests: [PR('open', 'pending')], status: line('Running checks: 2 of 3 suites passed') } },
  thinking: { agent: { ...galleryAgent('thinking'), name: 'Plan the cache layer', status: null } },
  needs: { agent: { ...galleryAgent('waiting'), name: 'Pick a database', issue: ISSUE, lastMessage: 'Postgres or SQLite for the local store?' } },
  permission: {
    agent: {
      ...galleryAgent('needs-permission'),
      name: 'Clean the build',
      permissions: [{ id: 'ask', toolName: 'Bash', toolInput: { command: 'rm -rf apps/desktop/out && pnpm --filter desktop build && pnpm --filter daemon build' }, subagent: null, requestedAt: JUST_NOW, heldUntil: null, asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null }],
    },
  },
  failed: { agent: { ...galleryAgent('failed'), name: 'Migrate the schema', notice: 'Stopped while running the migration.' } },
  idle: { agent: { ...galleryAgent('idle'), name: 'Write the README', pullRequests: [], status: line('Docs in; ready for another task') } },
  done: { agent: { ...galleryAgent('done'), name: 'Write onboarding docs', endedAt: AT, exitCode: 0, shellSessionId: 'porthole-done-shell', pullRequests: [PR('merged', 'passing')], status: line('Added a Getting started page') } },
  paused: { agent: { ...galleryAgent('hibernated'), name: 'Mutation rate sweep', status: null, hibernated: { at: AT, by: null, byId: null } } },
  limit: { agent: { ...galleryAgent('rate-limited'), name: 'Refactor the parser', status: line('Halfway through the tokenizer') } },
  review: {
    agent: { ...galleryAgent('idle'), name: 'Fix login redirect · review r2', reviewOf: 'gallery-running', issue: ISSUE, pullRequests: [] },
    implementer: { ...galleryAgent('running'), name: 'Fix login redirect' },
  },
  scheduled: { agent: { ...galleryAgent('scheduled'), name: 'Nightly fitness report' } },
};

/**
 * A reviewer at work, named as the board names it, its builder's name and its round: its word says Working and its name
 * reads as its builder's, so the mark after its name is what says it reviews.
 */
export const WORKING_REVIEWER: { agent: Agent; implementer: Agent } = {
  agent: { ...galleryAgent('running'), sessionId: 'porthole-reviewer-working', name: 'Fix login redirect · review r2', reviewOf: 'gallery-running', issue: ISSUE, pullRequests: [PR('open', 'pending')], status: line('Reading the redirect handler and its tests') },
  implementer: PORTHOLE_TILES.review.implementer!,
};

/** A reviewer at work whose name is cut short: its eye still follows the name, before the name's ellipsis gives out. */
export const REVIEWER_LONG: Agent = { ...WORKING_REVIEWER.agent, sessionId: 'porthole-reviewer-long', name: 'Restart the dev server under launchd once its config moves · review r2' };

/** A builder and its reviewer side by side, as they sit in their huddle: the same name, told apart by the reviewer's mark. */
export const REVIEWER_PAIR: { builder: Agent; reviewer: Agent } = {
  builder: { ...galleryAgent('running'), sessionId: 'gallery-running', name: 'Fix login redirect', issue: ISSUE, pullRequests: [PR('open', 'pending')], status: line('Fixing the redirect after sign-in') },
  reviewer: WORKING_REVIEWER.agent,
};

/** The pair's cell spans two of the gallery's columns, its two tiles a column's gap apart. */
export const PAIR_CELL = { gridColumn: 'span 2', display: 'flex', gap: 'var(--space-6)' };

/** The Captain, muted, with two subagents at work: its badge on the top edge's left end, its subagents perched after it, and its bell beside its name. */
export const CAPTAIN: Agent = { ...galleryAgent('running'), sessionId: 'porthole-captain', name: 'Captain', master: true, muted: true, pullRequests: [], status: line('Reading the board for the first digest') };

// Each shot takes in the subagents perched on the tile's top edge.
export const PERCH_ROOM = { paddingTop: 'var(--space-4-5)' };

/** A tile's cell in the gallery, at the size a tile has on the board. */
export const GlanceCell = ({ testId, children }: { testId: string; children: ReactNode }) => (
  <div style={PERCH_ROOM} data-testid={testId}>
    <div style={AGENT_TILE_SIZE}>{children}</div>
  </div>
);

/** A line as long as an agent can set, every character of which its tile shows. */
export const AT_THE_CAP = 'Running checks: two of three suites passed, and the third waits on the macOS runner to come back before the merge lands.';

/** A tile with the most to fit: a name cut short, a line at the cap with its progress after it, a long ticket and pull request, and a repo outside its zones. */
export const LONG: Agent = {
  ...PORTHOLE_TILES.working.agent,
  sessionId: 'porthole-long',
  name: 'Restart the dev server under launchd once its config moves',
  issue: { provider: 'linear', id: 'ACME-1824', title: 'Move the dev server config', url: '' },
  pullRequests: [{ number: 12_345, title: 'Restart the dev server under launchd', url: '', state: 'open', checks: 'pending' }],
  status: line(AT_THE_CAP, 40),
};
export const LONG_REPO = 'desktop-companion-workbench';

/** An agent's tile in the Porthole design in each glance state, then two reviewers at work (one with a long name), a builder beside its reviewer, the Captain, and one with the most to fit: the gallery shows them, at rest and on hover. */
export function PortholeTileGallery() {
  return (
    <div className="tile-gallery" data-testid="porthole-tile-gallery">
      {GLANCE_STATES.map((state) => {
        const { agent, implementer } = PORTHOLE_TILES[state];
        return (
          <GlanceCell key={state} testId={`porthole-tile-${state}`}>
            <PortholeTile id={`porthole-${state}`} selected={false} agent={{ ...agent, sessionId: `porthole-${state}` }} implementer={implementer} />
          </GlanceCell>
        );
      })}
      <GlanceCell testId="porthole-tile-reviewer-working">
        <PortholeTile id="porthole-reviewer-working" selected={false} agent={WORKING_REVIEWER.agent} implementer={WORKING_REVIEWER.implementer} />
      </GlanceCell>
      <GlanceCell testId="porthole-tile-reviewer-long">
        <PortholeTile id="porthole-reviewer-long" selected={false} agent={REVIEWER_LONG} implementer={WORKING_REVIEWER.implementer} />
      </GlanceCell>
      <div style={{ ...PERCH_ROOM, ...PAIR_CELL }} data-testid="porthole-tile-reviewer-pair">
        {[REVIEWER_PAIR.builder, REVIEWER_PAIR.reviewer].map((agent) => (
          <div key={agent.sessionId} style={AGENT_TILE_SIZE}>
            <PortholeTile id={`porthole-pair-${agent.sessionId}`} selected={false} agent={{ ...agent, sessionId: `porthole-pair-${agent.sessionId}` }} implementer={agent.reviewOf === null ? undefined : REVIEWER_PAIR.builder} />
          </div>
        ))}
      </div>
      <GlanceCell testId="porthole-tile-captain">
        <PortholeTile id="porthole-captain" selected={false} agent={CAPTAIN} />
      </GlanceCell>
      <GlanceCell testId="porthole-tile-long">
        <PortholeTile id="porthole-long" selected={false} agent={LONG} repo={LONG_REPO} />
      </GlanceCell>
    </div>
  );
}
