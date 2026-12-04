import type { Agent } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE, CHIP_SIZE } from '@agent-board/daemon/board-layout';
import { FoldedChip } from './FoldedChip';
import { HybridTile } from './HybridTile';
import { galleryAgent, SHELL, START, START_FAILED } from './TileGallery';

const AT = '2026-01-01T00:00:00.000Z';

const line = (summary: string, progress: number | null = null): Agent['status'] => ({ summary, progress, updatedAt: AT, setBy: null });

/**
 * An agent's calm tile in each of the six statuses, by the name its screenshot takes, one a restart stopped (Stopped,
 * asleep as a paused one, with Wake), a reviewer with its round, and one to show the technical layer; then the Captain.
 */
const TILES: Record<string, Agent> = {
  working: { ...galleryAgent('running'), name: 'Fix login redirect', subagents: [], pullRequests: [], status: line('Running checks: 2 of 3 suites passed', 66) },
  waiting: { ...galleryAgent('needs-permission'), name: 'Clean the build', muted: false },
  done: { ...galleryAgent('idle'), name: 'Write onboarding docs', pullRequests: [], status: line('Added a Getting started page') },
  paused: {
    ...galleryAgent('hibernated'),
    name: 'Mutation rate sweep',
    status: null,
    // Paused a while ago by the clock, as the gallery's other times are, so its age never grows from day to day.
    hibernated: { at: new Date(Date.now() - 14 * 60_000).toISOString(), by: null, byId: null },
  },
  scheduled: { ...galleryAgent('scheduled'), name: 'Nightly fitness report' },
  problem: { ...galleryAgent('failed'), name: 'Migrate the schema', notice: 'Stopped while running the migration.' },
  stopped: { ...galleryAgent('stopped-by-restart'), name: 'Kobo shelf sync' },
  reviewer: { ...galleryAgent('running'), sessionId: 'calm-reviewer', name: 'Fix login redirect · review r2', reviewOf: 'calm-working', subagents: [], pullRequests: [], status: line('Reading the redirect handler and its tests') },
  technical: {
    ...galleryAgent('done'),
    name: 'Write onboarding docs',
    model: 'opus',
    effort: 'high',
    branch: 'docs/onboarding',
    endedAt: AT,
    exitCode: 0,
    shellSessionId: 'gallery-technical-shell',
    status: line('Added a Getting started page'),
    pullRequests: [{ number: 43, title: 'Docs', url: '', state: 'merged', checks: 'passing' }],
  },
};

/** The Captain, muted, with two subagents at work: its badge, its subagents perched after it, and its bell beside its name. */
const CAPTAIN: Agent = { ...galleryAgent('running'), sessionId: 'calm-captain', name: 'Captain', master: true, muted: true, pullRequests: [], status: line('Reading the board for the first digest') };

// The Captain's shot takes in its badge and the subagents perched on its top edge.
const PERCH_ROOM = { paddingTop: 'var(--space-4-5)' };

// Each row's tiles stand on one line, the Captain's beside the rest, its perch room above it.
const ROWS_ON_ONE_LINE = { alignItems: 'end' };

/** A shell's calm tile: running, stopped by a restart, every pane ended, and with its panes counted by the technical layer. */
const SHELLS = {
  running: { ...SHELL, endedPanes: [], exitCodes: {} },
  stopped: { ...SHELL, name: 'Watch the logs', endedPanes: [], exitCodes: {}, stoppedPanes: ['left'] },
  ended: { ...SHELL, name: 'Seed the database', endedPanes: ['left', 'right'], exitCodes: { left: 0, right: 0 } },
};

/** Closed agents folded to chips: finished, merged and one that failed. */
const CHIPS: Record<string, Agent> = {
  done: { ...galleryAgent('done'), name: 'Write onboarding docs', endedAt: AT, exitCode: 0, shellSessionId: 'chip-done-shell', pullRequests: [] },
  merged: { ...galleryAgent('done'), name: 'Fix login redirect', endedAt: AT, exitCode: 0, shellSessionId: 'chip-merged-shell', pullRequests: [{ number: 43, title: 'Fix', url: '', state: 'merged', checks: 'passing' }] },
  problem: { ...galleryAgent('failed'), name: 'Migrate the schema', endedAt: AT, exitCode: 1, shellSessionId: 'chip-problem-shell' },
};

/** Every status's calm tile under the Simplified design, and one with its technical line: the gallery shows it. */
export function CalmTileGallery() {
  return (
    <div className="tile-gallery" style={ROWS_ON_ONE_LINE} data-testid="calm-tile-gallery">
      {Object.entries(TILES).map(([name, agent]) => (
        <div key={name} style={AGENT_TILE_SIZE} data-testid={`simplified-tile-${name}`}>
          <HybridTile id={`calm-${name}`} tile={{ label: agent.name, harness: agent.harness, agent, implementer: agent.reviewOf === null ? undefined : TILES.working }} />
        </div>
      ))}
      <div style={PERCH_ROOM} data-testid="simplified-tile-captain">
        <div style={AGENT_TILE_SIZE}>
          <HybridTile id="calm-captain" tile={{ label: CAPTAIN.name, harness: CAPTAIN.harness, agent: CAPTAIN }} />
        </div>
      </div>
      {Object.entries(SHELLS).map(([name, shell]) => (
        <div key={name} style={AGENT_TILE_SIZE} data-testid={`simplified-shell-tile-${name}`}>
          <HybridTile id={`calm-shell-${name}`} tile={{ label: shell.name, harness: null, shell }} />
        </div>
      ))}
      {[START, START_FAILED].map((start) => (
        <div key={start.sessionId} style={AGENT_TILE_SIZE} data-testid={`simplified-start-tile-${start.error === null ? 'starting' : 'failed'}`}>
          <HybridTile id={`start:${start.sessionId}`} tile={{ label: start.name, harness: start.harness, start }} />
        </div>
      ))}
      <div className="calm-chip-gallery" data-testid="simplified-folded-chips">
        {Object.entries(CHIPS).map(([name, agent]) => (
          <div key={name} style={CHIP_SIZE}>
            <FoldedChip id={`chip-${name}`} agent={agent} />
          </div>
        ))}
      </div>
    </div>
  );
}
