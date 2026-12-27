import { FIRST_PROMPT, type Agent } from '@agent-board/daemon/protocol';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { GLANCE_STATES } from './glance-tile';
import { CAPTAIN, GlanceCell, LONG, LONG_REPO, PAIR_CELL, PERCH_ROOM, PORTHOLE_TILES, REVIEWER_LONG, REVIEWER_PAIR, WORKING_REVIEWER } from './PortholeTileGallery';
import { ShelfTile } from './ShelfTile';

/** A reviewer with its ticket, a pull request and a schedule: the fullest band, whose long times shorten with an ellipsis. */
const SCHEDULED_FULL: Agent = {
  ...PORTHOLE_TILES.review.agent,
  sessionId: 'shelf-scheduled-full',
  issue: { provider: 'linear', id: 'ACME-1824', title: 'Move the dev server config', url: '' },
  pullRequests: [{ number: 12_345, title: 'Restart the dev server under launchd', url: '', state: 'open', checks: 'pending' }],
  schedule: PORTHOLE_TILES.scheduled.agent.schedule,
};

/** A tile whose first prompt is typed and not sent: the prompt row, with its own buttons, in its line's place. */
const UNSENT: Agent = { ...PORTHOLE_TILES.idle.agent, sessionId: 'shelf-unsent', name: 'Tidy the release notes', unsent: FIRST_PROMPT };

/**
 * An agent's tile in the Shelf design in each glance state, at rest and on hover: the same agents the Porthole gallery
 * draws, so the two designs can be set side by side. Then a reviewer at work, one with a long name, a builder beside its reviewer, the Captain, one with the most to fit in the tile's fixed size, a reviewer with the fullest band, and one with a prompt row in its line's place.
 */
export function ShelfTileGallery() {
  return (
    <div className="tile-gallery" data-testid="shelf-tile-gallery">
      {GLANCE_STATES.map((state) => {
        const { agent, implementer } = PORTHOLE_TILES[state];
        return (
          // Each shot takes in the robot's head over the tile's top edge.
          <GlanceCell key={state} testId={`shelf-tile-${state}`}>
            <ShelfTile id={`shelf-${state}`} selected={false} agent={{ ...agent, sessionId: `shelf-${state}` }} implementer={implementer} />
          </GlanceCell>
        );
      })}
      <GlanceCell testId="shelf-tile-reviewer-working">
        <ShelfTile id="shelf-reviewer-working" selected={false} agent={{ ...WORKING_REVIEWER.agent, sessionId: 'shelf-reviewer-working' }} implementer={WORKING_REVIEWER.implementer} />
      </GlanceCell>
      <GlanceCell testId="shelf-tile-reviewer-long">
        <ShelfTile id="shelf-reviewer-long" selected={false} agent={{ ...REVIEWER_LONG, sessionId: 'shelf-reviewer-long' }} implementer={WORKING_REVIEWER.implementer} />
      </GlanceCell>
      <div style={{ ...PERCH_ROOM, ...PAIR_CELL }} data-testid="shelf-tile-reviewer-pair">
        {[REVIEWER_PAIR.builder, REVIEWER_PAIR.reviewer].map((agent) => (
          <div key={agent.sessionId} style={AGENT_TILE_SIZE}>
            <ShelfTile id={`shelf-pair-${agent.sessionId}`} selected={false} agent={{ ...agent, sessionId: `shelf-pair-${agent.sessionId}` }} implementer={agent.reviewOf === null ? undefined : REVIEWER_PAIR.builder} />
          </div>
        ))}
      </div>
      <GlanceCell testId="shelf-tile-captain">
        <ShelfTile id="shelf-captain" selected={false} agent={{ ...CAPTAIN, sessionId: 'shelf-captain' }} />
      </GlanceCell>
      <GlanceCell testId="shelf-tile-long">
        <ShelfTile id="shelf-long" selected={false} agent={{ ...LONG, sessionId: 'shelf-long' }} repo={LONG_REPO} />
      </GlanceCell>
      <GlanceCell testId="shelf-tile-scheduled-full">
        <ShelfTile id="shelf-scheduled-full" selected={false} agent={SCHEDULED_FULL} implementer={PORTHOLE_TILES.review.implementer} repo={LONG_REPO} />
      </GlanceCell>
      <GlanceCell testId="shelf-tile-unsent">
        <ShelfTile id="shelf-unsent" selected={false} agent={UNSENT} />
      </GlanceCell>
    </div>
  );
}
