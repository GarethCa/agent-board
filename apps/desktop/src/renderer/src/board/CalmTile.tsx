import { calmFace, technicalLine, huddleCalmFace, type CalmFace } from './calm-tile';
import { HarnessMark } from './HarnessMark';
import { StatusMark } from './StatusMark';
import { SimpleTileFrame, type SimpleFaceReader, type SimpleTileParts, type SimpleTileProps } from './SimpleTileFrame';

const CALM_READER: SimpleFaceReader<CalmFace> = { face: calmFace, huddle: huddleCalmFace };

/**
 * An agent's tile under the Simplified design, a calm tile (docs/adr/0022-simplified-design.md): its name and, on hover,
 * Expand and ⋯, one grey line of what it is doing or asks, the verdict of a review it wrote, its status, and
 * one button only when there is something to do, filled only while it needs the user. Show technical details adds a
 * mono line of its AI, branch, pull requests and raw state under it. It keeps the Classic tile's root and its data, so
 * the board finds, drops onto and measures it as it does that one.
 */
export function CalmTile(props: SimpleTileProps) {
  return (
    <SimpleTileFrame {...props} design="calm" reader={CALM_READER}>
      {(parts) => <CalmFaceParts {...parts} />}
    </SimpleTileFrame>
  );
}

function CalmFaceParts({ agent, face, status, ask, look, head, reviewer, prompt, action, times, repo, verdict, fitted, extras }: SimpleTileParts<CalmFace>) {
  const { line } = face;
  return (
    <>
      {head}
      {/* What waits on the user's click to reach the agent comes first, with its own buttons, in the line's place. */}
      {prompt ??
        ((line !== null || times !== undefined) && (
          // Above a review's verdict it takes the lines the tile has left: a name on two lines leaves it one.
          <span key={verdict ? 'fitted' : 'line'} ref={verdict ? fitted : undefined} className="calm-tile-line" data-testid="tile-line" title={line ?? undefined}>
            {/* Its times lead, so the line's two-line cut never takes them. */}
            {times !== undefined && (
              <span className="calm-tile-times" data-testid="tile-times">
                {times.text}
                {line !== null && ' · '}
              </span>
            )}
            {line}
          </span>
        ))}
      {verdict && <span className="calm-tile-verdict">{verdict}</span>}
      <span className="calm-tile-foot">
        <span className="calm-tile-state">
          <StatusMark status={status} word={face.word} ask={ask} character={look} />
          {reviewer}
        </span>
        {repo}
        {extras}
        {action}
      </span>
      <span className="calm-tile-technical" data-testid="tile-technical" data-technical-detail="">
        <HarnessMark harness={agent.harness} />
        <span className="calm-tile-technical-text">{technicalLine(agent)}</span>
      </span>
    </>
  );
}
