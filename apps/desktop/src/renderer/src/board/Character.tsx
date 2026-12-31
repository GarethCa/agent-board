import { memo, type ComponentProps } from 'react';
import type { AgentFace, AgentProp } from '@agent-board/daemon/character';
import type { Harness } from '@agent-board/daemon/protocol';
import { STATE_LABELS } from '../states';
import { characterDrawing, pixelSnapped, standingDrawing, type CharacterBody, type CharacterPose } from './character-figures';
import { useDrawnStyle, type DrawnStyle } from './characters';

/** Each pose in words, as the tile's state says it. */
export const POSE_LABELS: Record<CharacterPose, string> = { ...STATE_LABELS, reading: 'reading', writing: 'writing code', testing: 'testing', 'waiting-on-review': 'waiting on review' };

/** The body each harness's characters have: every agent shares one colour, so the shape tells them apart. */
const BODIES: Record<Harness, CharacterBody> = { claude: 'bean', codex: 'block' };


/**
 * A small robot standing for an agent or subagent: its pose and face show what it is doing, its body which harness it
 * runs (a bean for Claude, a block for Codex), drawn in `style`, `height` px tall (Pixel snaps its height so it never
 * blurs). An agent's own pose may carry a `face` and a `prop` it gave it, drawn in place of the pose's own.
 */
export const Character = memo(function Character({
  harness,
  pose,
  face,
  prop,
  label,
  style = 'bean',
  height = 32,
  testId = 'character',
  decorative = false,
}: {
  harness: Harness;
  pose: CharacterPose;
  face?: AgentFace;
  prop?: AgentProp;
  /** What it is, e.g. `Explore`; read out with its pose. */
  label?: string;
  style?: DrawnStyle;
  height?: number;
  testId?: string;
  /** The word beside it says all it does: screen readers skip it. */
  decorative?: boolean;
}) {
  const { viewBox, drawing } = characterDrawing(style, BODIES[harness], pose, face, prop);
  const [, , boxWidth = 1, boxHeight = 1] = viewBox.split(' ').map(Number);
  const tall = style === 'pixel' ? pixelSnapped(height) : height;
  return (
    <svg
      className="character"
      data-testid={testId}
      data-pose={pose}
      data-face={face}
      data-prop={prop}
      data-harness={harness}
      data-body={BODIES[harness]}
      data-style={style}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label === undefined ? POSE_LABELS[pose] : `${label}: ${POSE_LABELS[pose]}` })}
      viewBox={viewBox}
      width={Math.round((tall * boxWidth) / boxHeight)}
      height={tall}
    >
      {drawing}
    </svg>
  );
});

/** A character in the style picked in Settings, or Classic with Characters off: onboarding's pictures. */
export function PickedCharacter(props: Omit<ComponentProps<typeof Character>, 'style'>) {
  return <Character {...props} style={useDrawnStyle()} />;
}

/** How tall a sender stands, in px: the chat's sheet sets its own height. */
const SENDER_HEIGHT = 32;

/** A character standing at ease, eyes open and arms down, in its harness's body: who a message is from. */
export const Sender = memo(function Sender({ harness, style }: { harness: Harness; style: DrawnStyle }) {
  const { viewBox, drawing } = standingDrawing(style, BODIES[harness]);
  const [, , boxWidth = 1, boxHeight = 1] = viewBox.split(' ').map(Number);
  return (
    <svg className="character" data-testid="sender-figure" data-harness={harness} data-body={BODIES[harness]} data-style={style} aria-hidden viewBox={viewBox} width={Math.round((SENDER_HEIGHT * boxWidth) / boxHeight)} height={SENDER_HEIGHT}>
      {drawing}
    </svg>
  );
});
