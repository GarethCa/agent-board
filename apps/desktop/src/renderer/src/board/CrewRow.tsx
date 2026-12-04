// A resting huddle's crew row: its helpers as little robots at the end of its footer, before its button. Every tile
// design draws the same row, and it scales with the card like the rest of it, so zoomed out it is only small.
import { useContext, type MouseEvent, type ReactElement } from 'react';
import type { Agent, NeedsYouShows } from '@agent-board/daemon/protocol';
import { useCharacterStyle, type CharacterStyle } from './characters';
import { TileCharacter } from './TileCharacter';
import { FrostBadge } from './FrostMark';
import { HELPER_ICONS } from './huddle-parts';
import { crewLook, crewRow, crewTip, helperIcon, type CrewRow as CrewRowFacts, type HelperIcon } from './huddle';
import { TileActionsContext, type TileActions } from './tile';

/** How tall a helper's robot is drawn, in px at 100%: a little under the tile's own character. */
const CREW_ROBOT_HEIGHT = 18;

/**
 * A huddle's helpers as robots, or nothing with no helpers. `button`: the footer has its one button, so the row draws
 * one robot fewer. A robot opens the huddle's pop-up on its helper's tab; the "+N" opens the huddle's Board tab.
 */
export function CrewRow({ chat, helpers, shows, button }: { chat: Agent; helpers: readonly Agent[]; shows: NeedsYouShows; button: boolean }) {
  const actions = useContext(TileActionsContext);
  const style = useCharacterStyle();
  if (helpers.length === 0) return null;
  const icons = helpers.map((helper) => helperIcon(helper, shows));
  return (
    <CrewRowView
      row={crewRow(icons, { button })}
      tight={crewRow(icons, { button, tight: true })}
      style={style}
      {...crewOpens(actions, chat)}
    />
  );
}

/** What the row's buttons open: a robot, the huddle's pop-up on that helper's tab; the "+N", the huddle's Board tab. */
export function crewOpens(actions: Pick<TileActions, 'popUp' | 'openHuddleBoard'>, chat: Agent): { onRobot(sessionId: string): void; onMore(): void } {
  return {
    onRobot: (sessionId) => actions.popUp(chat, undefined, sessionId),
    onMore: () => actions.openHuddleBoard(chat.sessionId),
  };
}

/** A click on the row's own buttons opens what they name, never the tile under them. */
const stop = (event: MouseEvent) => event.stopPropagation();

/**
 * The row as drawn, from its facts: no hooks, so its clicks are tested directly. `tight` is the row a crowded footer falls
 * back to, one robot and a "+N": `useFooterFold` sets `data-tight` on the row when even its badges folding leaves the
 * footer too long, and the stylesheet then hides the robots past the first and the full "+N", and shows the tight one.
 */
export function CrewRowView({ row, tight, style, onRobot, onMore }: { row: CrewRowFacts; tight: CrewRowFacts; style: CharacterStyle; onRobot(sessionId: string): void; onMore(): void }): ReactElement {
  const more = (facts: CrewRowFacts, form: 'full' | 'tight') => (
    <button
      key={`more-${form}`}
      type="button"
      className="huddle-crew-more subagent-overflow nodrag"
      data-testid="huddle-crew-more"
      data-crew-more={form}
      data-ask={facts.foldedAsks || undefined}
      title={facts.folded.map(crewTip).join('\n')}
      aria-label={`${facts.folded.length} more: open the huddle's Board tab`}
      onClick={(event) => {
        stop(event);
        onMore();
      }}
      onDoubleClick={stop}
    >
      +{facts.folded.length}
    </button>
  );
  return (
    <span className="huddle-crew" data-testid="huddle-crew" role="group" aria-label={row.label} data-crew="">
      {row.shown.map((icon, index) => (
        <button
          key={icon.sessionId}
          type="button"
          className="huddle-crew-robot nodrag"
          data-testid="huddle-crew-robot"
          data-crew-robot={icon.sessionId}
          data-crew-rest={index > 0 || undefined}
          data-state={icon.state}
          title={crewTip(icon)}
          aria-label={crewTip(icon)}
          onClick={(event) => {
            stop(event);
            onRobot(icon.sessionId);
          }}
          onDoubleClick={stop}
        >
          <CrewRobot icon={icon} style={style} />
        </button>
      ))}
      {row.folded.length > 0 && more(row, 'full')}
      {tight.folded.length > 0 && more(tight, 'tight')}
    </span>
  );
}

/** One helper's robot in its pose, or with characters Off its kind's icon in its state's ring, frosted as on the Board tab. */
function CrewRobot({ icon, style }: { icon: HelperIcon; style: CharacterStyle }) {
  if (style === 'off') {
    return (
      <span className="huddle-helper-card-icon huddle-crew-icon" data-state={icon.state} data-frozen={icon.frozen}>
        {HELPER_ICONS[icon.kind]}
        <FrostBadge kind={icon.frozen} />
      </span>
    );
  }
  return <TileCharacter harness={icon.harness} {...crewLook(icon)} style={style} height={CREW_ROBOT_HEIGHT} />;
}
