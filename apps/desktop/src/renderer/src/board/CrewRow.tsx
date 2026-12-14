// A huddle's crew on its card's top edge: its helpers as robots, perched before its chat's subagents (`SubagentPerch`).
// Every tile design draws the same crew, and it scales with the card like the rest of it, so zoomed out it is only small.
import type { MouseEvent, ReactElement } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { CharacterStyle } from './characters';
import { TileCharacter } from './TileCharacter';
import { FrostBadge } from './FrostMark';
import { HELPER_ICONS } from './huddle-parts';
import { crewLook, crewTip, type CrewRow as CrewRowFacts, type HelperIcon } from './huddle';
import type { TileActions } from './tile';

/** What the crew's buttons open: a robot, the huddle's pop-up on that helper's tab; the "+N", the huddle's Board tab. */
export function crewOpens(actions: Pick<TileActions, 'popUp' | 'openHuddleBoard'>, chat: Agent): { onRobot(sessionId: string): void; onMore(): void } {
  return {
    onRobot: (sessionId) => actions.popUp(chat, undefined, sessionId),
    onMore: () => actions.openHuddleBoard(chat.sessionId),
  };
}

/** A click on the crew's own buttons opens what they name, never the tile under them. */
const stop = (event: MouseEvent) => event.stopPropagation();

/** The crew as drawn, from its facts: no hooks, so its clicks are tested directly. */
export function CrewRowView({ row, style, height, onRobot, onMore }: { row: CrewRowFacts; style: CharacterStyle; height: number; onRobot(sessionId: string): void; onMore(): void }): ReactElement {
  return (
    <span className="huddle-crew" data-testid="huddle-crew" role="group" aria-label={row.label}>
      {row.shown.map((icon) => (
        <button
          key={icon.sessionId}
          type="button"
          className="huddle-crew-robot nodrag"
          data-testid="huddle-crew-robot"
          data-crew-robot={icon.sessionId}
          data-state={icon.state}
          title={crewTip(icon)}
          aria-label={crewTip(icon)}
          onClick={(event) => {
            stop(event);
            onRobot(icon.sessionId);
          }}
          onDoubleClick={stop}
        >
          <CrewRobot icon={icon} style={style} height={height} />
        </button>
      ))}
      {row.folded.length > 0 && (
        <button
          type="button"
          className="huddle-crew-more subagent-overflow nodrag"
          data-testid="huddle-crew-more"
          data-ask={row.foldedAsks || undefined}
          title={row.folded.map(crewTip).join('\n')}
          aria-label={`${row.folded.length} more helpers: open the huddle's Board tab`}
          onClick={(event) => {
            stop(event);
            onMore();
          }}
          onDoubleClick={stop}
        >
          +{row.folded.length}
        </button>
      )}
    </span>
  );
}

/** One helper's robot in its pose, or with characters Off its kind's icon in its state's ring, frosted as on the Board tab. */
function CrewRobot({ icon, style, height }: { icon: HelperIcon; style: CharacterStyle; height: number }) {
  if (style === 'off') {
    return (
      <span className="huddle-helper-card-icon huddle-crew-icon" data-state={icon.state} data-frozen={icon.frozen}>
        {HELPER_ICONS[icon.kind]}
        <FrostBadge kind={icon.frozen} />
      </span>
    );
  }
  return <TileCharacter harness={icon.harness} {...crewLook(icon)} style={style} height={height} />;
}
