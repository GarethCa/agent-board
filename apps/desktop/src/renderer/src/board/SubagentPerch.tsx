import { useContext, useEffect, useReducer, type CSSProperties } from 'react';
import type { Agent, Harness, NeedsYouShows, Subagent } from '@agent-board/daemon/protocol';
import { Character } from './Character';
import { useCharacterStyle } from './characters';
import { crewOpens, CrewRowView } from './CrewRow';
import { crewRow, helperIcon, type CrewRow } from './huddle';
import { LEAVE_MS, MAX_PERCHED, perch, poseOf } from './perch';
import { TileActionsContext } from './tile';

/** How tall a perched subagent is drawn, in px. */
const PERCHED_HEIGHT = 22;

/** A huddle's chat and the helpers its card holds, whose robots perch before its subagents. */
export interface PerchedCrew {
  chat: Agent;
  helpers: readonly Agent[];
  shows: NeedsYouShows;
}

/**
 * The places a huddle's helpers take on its card's top edge, and those left for its chat's subagents: the helpers come
 * first, as they are what the huddle holds, a "+N" taking one of their places past that. While a subagent is live the
 * helpers leave it one place, so one that needs you always perches.
 */
export function crewPlaces(crew: PerchedCrew | undefined, liveSubagents: number): { row: CrewRow | undefined; room: number } {
  if (crew === undefined || crew.helpers.length === 0) return { row: undefined, room: MAX_PERCHED };
  const row = crewRow(
    crew.helpers.map((helper) => helperIcon(helper, crew.shows)),
    liveSubagents > 0 ? MAX_PERCHED - 1 : MAX_PERCHED,
  );
  return { row, room: MAX_PERCHED - row.shown.length - (row.folded.length > 0 ? 1 : 0) };
}

/**
 * An agent's subagents as characters perched on its tile's top edge, in the picked style (Off keeps the bean and block),
 * after a huddle's helpers (`crew`): each helper's robot in its state, naming the helper and its line on hover, and
 * opening it on a click. A new subagent pops in; a finished one drops its result and fades; past the room (see
 * `perch` and `crewPlaces`) the rest show as an overflow count.
 */
export function SubagentPerch({ harness, subagents, crew }: { harness: Harness; subagents: readonly Subagent[]; crew?: PerchedCrew | undefined }) {
  // Redraws once the next leaving character is gone.
  const picked = useCharacterStyle();
  const actions = useContext(TileActionsContext);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const { row, room } = crewPlaces(crew, subagents.filter((subagent) => subagent.endedAt === null).length);
  const { perched, overflow, nextChangeInMs } = perch(subagents, Date.now(), room);
  useEffect(() => {
    if (nextChangeInMs === undefined) return;
    const timer = setTimeout(redraw, nextChangeInMs);
    return () => clearTimeout(timer);
  }, [nextChangeInMs]);

  if (row === undefined && perched.length === 0 && overflow === 0) return null;
  return (
    <div className="subagent-perch" data-testid="subagent-perch" style={{ '--leave-ms': `${LEAVE_MS}ms` } as CSSProperties}>
      {row !== undefined && crew !== undefined && <CrewRowView row={row} style={picked} height={PERCHED_HEIGHT} {...crewOpens(actions, crew.chat)} />}
      {perched.map((subagent) => (
        <span
          key={subagent.id}
          className="subagent"
          data-leaving={subagent.endedAt !== null ? 'true' : undefined}
          title={subagent.result === null ? subagent.type : `${subagent.type}: ${subagent.result}`}
        >
          <Character harness={harness} pose={poseOf(subagent)} label={subagent.type} style={picked === 'off' ? 'bean' : picked} height={PERCHED_HEIGHT} />
        </span>
      ))}
      {overflow > 0 && (
        <span className="subagent-overflow" data-testid="subagent-overflow" title={`${overflow} more subagents`}>
          +{overflow}
        </span>
      )}
    </div>
  );
}
