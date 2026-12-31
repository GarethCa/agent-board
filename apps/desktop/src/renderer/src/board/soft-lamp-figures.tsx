// Softer body and Little lamp: one drawer for both, each its own build. Both hold a prop out at the side with
// their eyes on it. The `figure-*` classes name the parts that move as it changes (app.css). The box is 40 units high, today's robot's 36 scaled up, and exactly as wide for its height; a prop
// reaches up to 5 units past its right edge.

import type { CSSProperties, ReactNode } from 'react';
import type { AgentFace, CharacterPose } from '@agent-board/daemon/character';
import { BODY_CLASS, INK, PAPER, PropAt, WORK, type CharacterBody, type CharacterDrawing, type Prop } from './character-parts';

const VIEW_BOX = '2.22 0 35.56 40';

/** The working colour, lighter than the accent in a dark theme, where the accent is too dim for a lamp. */
const FIGURE_WORK = 'var(--figure-work)';
const paintOf = (tone: string) => (tone === WORK ? FIGURE_WORK : tone);

/** What one style is built of. Everything but the outline is the same for the round and the square body. */
interface Build {
  outline: Record<CharacterBody, string>;
  /** Each eye's distance from the middle, its height, and the radius of its white and its pupil. */
  eye: { apart: number; y: number; white: number; pupil: number };
  /** Its hips' distance from the middle, and their height. */
  hip: { apart: number; y: number };
  /** The arms at rest, and with the right hand held out. */
  atRest: string;
  heldOut: string;
  /** The middle of a prop on the hand held out, and the height it stands on. */
  hand: { x: number; y: number };
  lamp: boolean;
}

type Style = 'soft' | 'lamp';

const BUILDS: Record<Style, Build> = {
  soft: {
    outline: {
      bean: 'M20 9.4C28.58 9.4 31.22 14.35 30.56 21.5C29.9 28.65 26.6 32.5 20 32.5C12.74 32.5 9.18 28.65 9.44 20.95C9.7 13.8 12.08 9.4 20 9.4Z',
      block: 'M14.4 9.9h11.2a4.6 4.6 0 0 1 4.6 4.6v13.1a4.6 4.6 0 0 1 -4.6 4.6h-11.2a4.6 4.6 0 0 1 -4.6 -4.6v-13.1a4.6 4.6 0 0 1 4.6 -4.6z',
    },
    eye: { apart: 4, y: 18.2, white: 3.1, pupil: 1.5 },
    hip: { apart: 4, y: 31.6 },
    atRest: 'M10.7 23L7.4 28.2M29.3 23L32.6 28.2',
    heldOut: 'M10.7 23L7.4 28.2M29.3 23L34.9 22.6',
    hand: { x: 35.8, y: 22.2 },
    lamp: false,
  },
  lamp: {
    outline: {
      bean: 'M20 8.9C27.22 8.9 29.44 13.9 28.89 21.12C28.33 28.34 25.55 32.23 20 32.23C13.89 32.23 10.89 28.34 11.11 20.57C11.33 13.34 13.33 8.9 20 8.9Z',
      block: 'M14.47 9.44h11.06a2.8 2.8 0 0 1 2.8 2.8v16.6a2.8 2.8 0 0 1 -2.8 2.8h-11.06a2.8 2.8 0 0 1 -2.8 -2.8v-16.6a2.8 2.8 0 0 1 2.8 -2.8z',
    },
    eye: { apart: 3.33, y: 17.2, white: 2.56, pupil: 1.22 },
    hip: { apart: 3.33, y: 31 },
    atRest: 'M12.2 21.1L8.9 26.7M27.8 21.1L31.1 26.7',
    heldOut: 'M12.2 21.1L8.9 26.7M27.8 21.1L33.6 22',
    hand: { x: 34.4, y: 21.6 },
    lamp: true,
  },
};

/** Shut eyes, each a line. */
type Shut = 'happy' | 'closed' | 'crossed' | 'blank';

/** Open eyes: where the pupils look from the middle, how far the lids are down (0 to 1), and how large the whites are. */
interface Open {
  look?: readonly [x: number, y: number];
  lid?: number;
  size?: number;
}

type Eyes = Shut | 'puzzled' | Open;

interface Posture {
  eyes: Eyes;
  /** How the body leans, sits or falls. A prop stays upright beside it. */
  turn?: string;
  /** Its body moves apart from its prop as it settles into the pose. */
  sways?: true;
  /** Its feet, where they aren't under its hips. */
  feet?: readonly [leftX: number, rightX: number, y: number];
  /** The arms: the right hand held out unless it says otherwise. */
  arms?: 'atRest' | 'heldOut' | Record<Style, string>;
  /** The prop's size, and its middle where it isn't on the hand held out. A robot standing at ease has none. */
  prop?: { scale: number; at?: Record<Style, readonly [x: number, y: number]> };
}

const SITTING = { turn: 'translate(0 3)', feet: [9.4, 30.6, 33.4] } as const;

const NEEDS_YOU_POSTURE: Posture = {
  eyes: { size: 1.2 },
  arms: { soft: 'M10.7 23L6 17.87L4.9 11M29.3 23L32.6 28.2', lamp: 'M12.2 21.1L7.48 17.07L6.2 11M27.8 21.1L31.1 26.7' },
  prop: { scale: 1.25, at: { soft: [34.8, 8.4], lamp: [33.4, 8.4] } },
};

const POSTURES: Record<PosedFigure['pose'], Posture> = {
  standing: { eyes: {}, arms: 'atRest' },
  starting: { eyes: 'blank', arms: 'atRest', prop: { scale: 1, at: { soft: [35, 9], lamp: [33.6, 9] } } },
  thinking: {
    eyes: { look: [0.4, -1] },
    turn: 'rotate(-3 20 36.7)',
    sways: true,
    arms: { soft: 'M10.7 23L7.4 28.2M29.3 23L30.91 28.25L25.9 26', lamp: 'M12.2 21.1L8.9 26.7M27.8 21.1L30.21 26.24L24.6 25.4' },
    prop: { scale: 1.05, at: { soft: [34, 6.4], lamp: [32.6, 6.4] } },
  },
  running: { eyes: { look: [0.95, -0.2] }, prop: { scale: 1.18 } },
  reading: { eyes: { look: [0.95, 0.4] }, prop: { scale: 1.25 } },
  writing: {
    eyes: { look: [0.95, 0.3], lid: 0.34 },
    arms: { soft: 'M10.7 23L7.4 28.2M29.3 23L34.3 20.2', lamp: 'M12.2 21.1L8.9 26.7M27.8 21.1L33 19.6' },
    prop: { scale: 1.25, at: { soft: [36.2, 16], lamp: [34.8, 15.4] } },
  },
  testing: { eyes: { look: [0.95, -0.2], lid: 0.2 }, prop: { scale: 1.2 } },
  'on-command': { eyes: { look: [0.95, 0.1] }, prop: { scale: 1.15 } },
  'waiting-on-review': { eyes: { look: [0.95, 0.1] }, prop: { scale: 1.15 } },
  'handing-off': {
    eyes: { look: [1, 0] },
    turn: 'rotate(4 20 36.7)',
    arms: { soft: 'M10.7 23L7.4 28.2M29.3 23L34.3 23.6', lamp: 'M12.2 21.1L8.9 26.7M27.8 21.1L33 23' },
    prop: { scale: 1.15, at: { soft: [37.88, 20.63], lamp: [36.52, 19.94] } },
  },
  waiting: NEEDS_YOU_POSTURE,
  'needs-permission': NEEDS_YOU_POSTURE,
  'rate-limited': { eyes: { look: [0.95, 0.7], lid: 0.4 }, prop: { scale: 1.15 } },
  done: {
    eyes: 'happy',
    feet: [15.4, 24.6, 36.7],
    arms: { soft: 'M10.7 23L6.1 14.6M29.3 23L33.7 15.4', lamp: 'M12.2 21.1L7.4 14.6M27.8 21.1L32.4 14.8' },
    prop: { scale: 1.15, at: { soft: [35.4, 8.2], lamp: [34, 8.2] } },
  },
  idle: {
    ...SITTING,
    eyes: { look: [0, 0.5], lid: 0.5 },
    arms: { soft: 'M10.7 23L7.4 28.2M29.3 23L32.7 25', lamp: 'M12.2 21.1L8.9 26.7M27.8 21.1L31.4 24.4' },
    prop: { scale: 1, at: { soft: [35.8, 25.2], lamp: [34.4, 24.6] } },
  },
  hibernated: {
    ...SITTING,
    eyes: 'closed',
    arms: { soft: 'M10.7 23L9.3 28M29.3 23L30.7 28.6', lamp: 'M12.2 21.1L10.6 28M27.8 21.1L29.4 28' },
    prop: { scale: 1.05, at: { soft: [34, 7], lamp: [32.6, 7] } },
  },
  failed: {
    eyes: 'crossed',
    turn: 'translate(0 3.6) rotate(90 20 24)',
    sways: true,
    arms: { soft: 'M10.7 23L7.5 15.6M29.3 23L27.7 26.2', lamp: 'M12.2 21.1L8.8 15.6M27.8 21.1L26.4 25.6' },
    prop: { scale: 1.3, at: { soft: [20, 7.6], lamp: [20, 7.6] } },
  },
  'stopped-by-restart': { eyes: 'blank', prop: { scale: 1.15 } },
};

/** The eyes for each face an agent may give its pose, in place of the pose's own. */
const AGENT_EYES: Record<AgentFace, Eyes> = {
  neutral: {},
  focused: { look: [0, 0.5], lid: 0.34 },
  happy: 'happy',
  puzzled: 'puzzled',
  surprised: { size: 1.2 },
  sleepy: { look: [0, 0.5], lid: 0.5 },
};

/** A coordinate worked out here, to the hundredth. */
const at = (value: number) => Number(value.toFixed(2));

const circle = (x: number, y: number, r: number) => `M${at(x - r)} ${at(y)}a${at(r)} ${at(r)} 0 1 0 ${at(2 * r)} 0a${at(r)} ${at(r)} 0 1 0 ${at(-2 * r)} 0z`;

/** A lid over an eye's white of radius `white`, down by `lid` (0 to 1, at most half), a little proud of it all round. */
function lidOver(x: number, y: number, white: number, lid: number): string {
  const r = white + 0.3;
  const edge = r * (2 * lid - 1);
  const half = Math.sqrt(r * r - edge * edge);
  return `M${at(x - half)} ${at(y + edge)}A${at(r)} ${at(r)} 0 0 1 ${at(x + half)} ${at(y + edge)}Z`;
}

const SHUT_EYES: Record<Shut, (x: number, y: number, r: number) => string> = {
  happy: (x, y, r) => `M${at(x - r)} ${at(y + r * 0.5)}Q${at(x)} ${at(y - r * 1.3)} ${at(x + r)} ${at(y + r * 0.5)}`,
  closed: (x, y, r) => `M${at(x - r)} ${at(y)}Q${at(x)} ${at(y + r * 1.4)} ${at(x + r)} ${at(y)}`,
  crossed: (x, y, r) => `M${at(x - r)} ${at(y - r)}L${at(x + r)} ${at(y + r)}M${at(x + r)} ${at(y - r)}L${at(x - r)} ${at(y + r)}`,
  blank: (x, y, r) => `M${at(x - r * 0.7)} ${at(y)}H${at(x + r * 0.7)}`,
};

function EyesOf({ build: { eye }, eyes }: { build: Build; eyes: Eyes }) {
  const { y, white, pupil } = eye;
  const [left, right] = [20 - eye.apart, 20 + eye.apart];
  if (typeof eyes === 'string' && eyes !== 'puzzled') {
    const line = SHUT_EYES[eyes];
    const r = white * 0.78;
    return <path d={line(left, y, r) + line(right, y, r)} fill="none" style={{ stroke: PAPER }} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />;
  }
  let whites = white;
  let pupils: string;
  let lids = '';
  if (eyes === 'puzzled') {
    // One eye open and looking up, the other narrowed under its lid.
    pupils = circle(left - 0.45, y - 0.9, pupil) + circle(right - 0.45, y + 0.6, pupil);
    lids = lidOver(right, y, white, 0.48);
  } else {
    const { look: [dx, dy] = [0, 0], lid, size = 1 } = eyes;
    whites = white * size;
    pupils = circle(left + dx, y + dy, pupil) + circle(right + dx, y + dy, pupil);
    if (lid !== undefined) lids = lidOver(left, y, whites, lid) + lidOver(right, y, whites, lid);
  }
  return (
    <>
      <path d={circle(left, y, whites) + circle(right, y, whites)} style={{ fill: PAPER }} />
      <path d={pupils} className="figure-pupils" style={{ fill: INK }} />
      {lids !== '' && <path d={lids} className={BODY_CLASS} />}
    </>
  );
}

/** The lamp on its stem, behind the body. A robot lying on its side has it bent up, or it would stick out past its ring. */
function Lamp({ tone, bent }: { tone: string; bent: boolean }) {
  const [x, y] = bent ? [14.4, 5.6] : [20, 3.6];
  return (
    <>
      <path d={bent ? 'M20 10V6.8L16.4 6' : 'M20 10V5.4'} fill="none" style={{ stroke: INK }} strokeWidth="1.7" />
      <circle cx={x} cy={y} r="2.9" style={{ fill: tone }} />
    </>
  );
}

function Limbs({ d, className, style }: { d: string; className?: string; style?: CSSProperties }) {
  return <path d={d} className={className} fill="none" style={{ stroke: INK, ...style }} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />;
}

/** Both arms, each from its shoulder: the right one, which holds the prop, turns about its own. */
function Arms({ d }: { d: string }) {
  const right = d.lastIndexOf('M');
  const [x, y] = d.slice(right + 1).split(/[ L]/);
  return (
    <>
      <Limbs d={d.slice(0, right)} />
      <Limbs d={d.slice(right)} className="figure-arm" style={{ transformOrigin: `${x}px ${y}px` }} />
    </>
  );
}

/**
 * What to draw: a pose, its prop in its colour, the colour the board gives the pose, and the face its agent gave it. A
 * robot `standing` at ease is in no state and holds nothing.
 */
export interface PosedFigure {
  pose: CharacterPose | 'standing';
  prop: Prop | null;
  tone: string;
  poseTone: string;
  agentFace: AgentFace | undefined;
}

/** Where a prop goes: its own place, or standing on the hand held out. */
function propPlace({ scale, at: places }: NonNullable<Posture['prop']>, hand: Build['hand'], style: Style): string {
  const [x, y] = places?.[style] ?? [hand.x, hand.y - 6 * scale];
  return `translate(${at(x)} ${at(y)}) scale(${scale}) translate(-6 -6)`;
}

function draw(style: Style, body: CharacterBody, { pose, prop, tone, poseTone, agentFace }: PosedFigure): CharacterDrawing {
  const build = BUILDS[style];
  const { eyes, turn, sways, feet } = POSTURES[pose];
  // The writing hand is up for the pencil and would cross any other prop, which stands on the hand held out instead.
  const { arms = 'heldOut', prop: held } = POSTURES[pose === 'writing' && prop !== 'pencil' ? 'testing' : pose];
  const { hip, hand } = build;
  const [leftFoot, rightFoot, ground] = feet ?? [20 - hip.apart, 20 + hip.apart, 36.7];
  const turned = (part: ReactNode) => {
    const inPlace = turn === undefined ? part : <g transform={turn}>{part}</g>;
    return sways ? <g className="figure-body">{inPlace}</g> : inPlace;
  };
  return {
    viewBox: VIEW_BOX,
    drawing: (
      <>
        {turned(
          <>
            <Limbs d={`M${at(20 - hip.apart)} ${hip.y}L${at(leftFoot)} ${ground}M${at(20 + hip.apart)} ${hip.y}L${at(rightFoot)} ${ground}`} />
            {build.lamp && <Lamp tone={paintOf(poseTone)} bent={pose === 'failed'} />}
            <path d={build.outline[body]} className={BODY_CLASS} />
            <g className="figure-eyes">
              <EyesOf build={build} eyes={agentFace === undefined ? eyes : AGENT_EYES[agentFace]} />
            </g>
          </>,
        )}
        {prop !== null && held !== undefined && <PropAt transform={propPlace(held, hand, style)} prop={prop} tone={paintOf(tone)} moves />}
        {turned(<Arms d={typeof arms === 'string' ? build[arms] : arms[style]} />)}
      </>
    ),
  };
}

export const drawSoft = (body: CharacterBody, figure: PosedFigure) => draw('soft', body, figure);
export const drawLamp = (body: CharacterBody, figure: PosedFigure) => draw('lamp', body, figure);
