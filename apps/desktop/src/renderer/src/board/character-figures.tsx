// How a character is drawn in each style. A drawing depends only on its style, body and pose, so each is made once and
// kept: a tile that redraws hands React the same elements, which it skips, however many agents are on the board.

import type { AgentFace, AgentProp, CharacterPose } from '@agent-board/daemon/character';
import type { DrawnStyle } from './characters';
import { BODY_CLASS, COMMAND, DONE, EYE, FAILED, FLOW, INK, LIMIT, NEEDS_YOU, PAPER, PAUSED, PropAt, RESTING, WORK, type CharacterBody, type CharacterDrawing, type Prop } from './character-parts';
import { drawLamp, drawSoft, type PosedFigure } from './soft-lamp-figures';

// Every pose a character can strike: the board's, and the ones an agent sets for its work.
export { CHARACTER_POSES, type CharacterPose } from '@agent-board/daemon/character';

export type { CharacterBody } from './character-parts';

type Face = 'blank' | 'up' | 'ahead' | 'down' | 'focus' | 'open' | 'side' | 'wide' | 'happy' | 'half' | 'closed' | 'crossed' | 'puzzled';
type Stance = 'stand' | 'tilt' | 'busy' | 'hold' | 'carry' | 'wave' | 'hop' | 'sit' | 'sleep' | 'topple';

/** What a pose is: the face, the stance and the prop, with the board's colour for it. */
interface PoseFigure {
  face: Face;
  stance: Stance;
  prop: Prop;
  tone: string;
}

/** A pose as it is drawn, with the face and prop its agent gave it. */
type Figure = Omit<PoseFigure, 'prop'> & PosedFigure;

const FIGURES: Record<CharacterPose, PoseFigure> = {
  starting: { face: 'blank', stance: 'stand', prop: 'boot', tone: WORK },
  thinking: { face: 'up', stance: 'tilt', prop: 'dots', tone: WORK },
  running: { face: 'ahead', stance: 'busy', prop: 'gear', tone: WORK },
  reading: { face: 'down', stance: 'hold', prop: 'book', tone: WORK },
  writing: { face: 'focus', stance: 'hold', prop: 'pencil', tone: WORK },
  testing: { face: 'focus', stance: 'hold', prop: 'flask', tone: WORK },
  'on-command': { face: 'open', stance: 'hold', prop: 'stopwatch', tone: COMMAND },
  'waiting-on-review': { face: 'side', stance: 'stand', prop: 'docclock', tone: PAUSED },
  'handing-off': { face: 'ahead', stance: 'carry', prop: 'doc', tone: FLOW },
  waiting: { face: 'wide', stance: 'wave', prop: 'bubble', tone: NEEDS_YOU },
  'needs-permission': { face: 'wide', stance: 'wave', prop: 'bubble', tone: NEEDS_YOU },
  'rate-limited': { face: 'up', stance: 'stand', prop: 'hourglass', tone: LIMIT },
  done: { face: 'happy', stance: 'hop', prop: 'tick', tone: DONE },
  idle: { face: 'half', stance: 'sit', prop: 'mug', tone: RESTING },
  hibernated: { face: 'closed', stance: 'sleep', prop: 'zz', tone: PAUSED },
  failed: { face: 'crossed', stance: 'topple', prop: 'alert', tone: FAILED },
  'stopped-by-restart': { face: 'blank', stance: 'stand', prop: 'plug', tone: RESTING },
};

/** The face drawn for each face an agent may give its pose. */
const AGENT_FACE_DRAWN: Record<AgentFace, Face> = { neutral: 'open', focused: 'focus', happy: 'happy', puzzled: 'puzzled', surprised: 'wide', sleepy: 'half' };

/**
 * A pose's figure, with the face and prop the agent gave it, if any. A prop of the agent's is drawn in the working
 * colour, never in the board's orange or red; its pose's own prop keeps the pose's colour.
 */
function figureOf(pose: CharacterPose, face: AgentFace | undefined, prop: AgentProp | undefined): Figure {
  const figure = FIGURES[pose];
  return {
    pose,
    agentFace: face,
    poseTone: figure.tone,
    face: face === undefined ? figure.face : AGENT_FACE_DRAWN[face],
    stance: figure.stance,
    prop: prop ?? figure.prop,
    tone: prop === undefined || prop === figure.prop ? figure.tone : WORK,
  };
}

/** At ease, eyes open and holding nothing. It is in no state, so its light, where it has one, is unlit grey. */
const STANDING_FIGURE: Figure = { pose: 'standing', face: 'open', stance: 'stand', prop: null, tone: RESTING, poseTone: RESTING, agentFace: undefined };

// -- Classic (Bean & Block): the board's robot, with limbs. ----------------------------------------------------------

/** A limb: a line from `x1 y1` (hip or shoulder) to `x2 y2`. */
type Limb = readonly [x1: number, y1: number, x2: number, y2: number];

const STANDING: readonly Limb[] = [[13, 28, 13, 33], [19, 28, 19, 33]];
const ARMS_DOWN: readonly Limb[] = [[9, 19, 6, 24], [23, 19, 26, 24]];
const SEATED: readonly Limb[] = [[12, 28, 7, 30], [20, 28, 25, 30]];

/** What each stance moves. Any it doesn't name is standing, arms down, prop at the shoulder. */
const STANCES: Partial<Record<Stance, { legs?: readonly Limb[]; arms: readonly Limb[]; raise?: string; prop?: string }>> = {
  hold: { arms: [[9, 19, 6, 24], [23, 19, 25.5, 14]] },
  busy: { arms: [[9, 19, 5.5, 21], [23, 19, 26.5, 16.5]] },
  tilt: { arms: [[9, 19, 6, 24], [23, 19, 20, 23]], prop: 'translate(19 -1) scale(0.9)' },
  wave: { arms: [[9, 19, 6, 24], [23, 17, 28.5, 9]], prop: 'translate(-1 -1) scale(0.82)' },
  carry: { arms: [[9, 19, 19, 21.5], [23, 19, 24, 22]], prop: 'translate(18.5 15) scale(0.85)' },
  hop: { legs: [[13, 28, 12, 31.5], [19, 28, 20, 31.5]], arms: [[9, 18, 5, 13], [23, 18, 27, 13]], raise: 'translate(0 -3)', prop: 'translate(21.5 -3) scale(0.78)' },
  sit: { legs: SEATED, arms: [[9, 20, 6.5, 25], [23, 20, 25.5, 25]], raise: 'translate(0 2.5)', prop: 'translate(22 9) scale(0.82)' },
  sleep: { legs: SEATED, arms: [[9, 20, 7.5, 25], [23, 20, 24.5, 25]], raise: 'translate(0 2.5)', prop: 'translate(21 -1) scale(0.9)' },
};

/** The props that paint an element: `paint` if given, or the design's body colour. */
const paintedAs = (paint: string | undefined) => (paint === undefined ? { className: BODY_CLASS } : { style: { fill: paint } });

/** A bean or block's limbs, body and face, standing at ease with arms down unless told otherwise. */
function BeanBody({ body, face = 'open', legs = STANDING, arms = ARMS_DOWN, paint }: { body: CharacterBody; face?: Face; legs?: readonly Limb[]; arms?: readonly Limb[]; paint?: string }) {
  const fill = paintedAs(paint);
  return (
    <>
      <path d={[...legs, ...arms].map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join('')} fill="none" style={{ stroke: INK }} strokeWidth="2" strokeLinecap="round" />
      {body === 'bean' ? (
        <path d="M16 8 C22.5 8 24.5 12.5 24 19 C23.5 25.5 21 29 16 29 C10.5 29 7.8 25.5 8 18.5 C8.2 12 10 8 16 8 Z" {...fill} />
      ) : (
        <rect x="8.5" y="8.5" width="15" height="20" rx="2.5" {...fill} />
      )}
      <BeanFace face={face} paint={paint} />
    </>
  );
}

/** A circle as path data, so a pair of them is one element. */
const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** Both eyes, drawn in as few elements as a paint each: every tile on the board has them. */
function BeanFace({ face, paint }: { face: Face; paint: string | undefined }) {
  const at = [13, 19];
  const both = (draw: (x: number) => string) => at.map(draw).join('');
  const lines = (draw: (x: number) => string) => <path d={both(draw)} fill="none" style={{ stroke: PAPER }} strokeWidth="1.3" strokeLinecap="round" />;
  const eyes = (whiteY: number, whiteR: number, pupil: (x: number) => string) => (
    <>
      <path d={both((x) => circle(x, whiteY, whiteR))} style={{ fill: PAPER }} />
      <path d={both(pupil)} style={{ fill: INK }} />
    </>
  );
  switch (face) {
    case 'closed':
      return lines((x) => `M${x - 1.8} 15.4Q${x} 17.4 ${x + 1.8} 15.4`);
    case 'crossed':
      return lines((x) => `M${x - 1.6} 13.9L${x + 1.6} 17.1M${x + 1.6} 13.9L${x - 1.6} 17.1`);
    case 'happy':
      return lines((x) => `M${x - 1.8} 16.3Q${x} 13.6 ${x + 1.8} 16.3`);
    case 'blank':
      return lines((x) => `M${x - 1.2} 15.5H${x + 1.2}`);
    case 'focus':
    case 'half': {
      const lid = (face === 'focus' ? 14.9 : 15.6) - 12.8;
      return (
        <>
          {eyes(15.5, 2.3, (x) => circle(x, 16, 1.1))}
          <path d={both((x) => `M${x - 2.6} 12.8h5.2v${lid}h-5.2z`)} {...paintedAs(paint)} />
        </>
      );
    }
    case 'wide':
      return eyes(15.3, 2.8, (x) => circle(x, 15.3, 1.3));
    case 'puzzled':
      // One eye wide and looking up, the other narrowed under its lid.
      return (
        <>
          {eyes(15.5, 2.3, (x) => circle(x - 0.4, x === at[0] ? 14.7 : 16, 1.1))}
          <path d={`M${at[1]! - 2.6} 12.8h5.2v2.6h-5.2z`} {...paintedAs(paint)} />
        </>
      );
    default: {
      const [dx, dy] = { ahead: [0.8, 0], side: [-0.8, 0.2], up: [0.3, -1], down: [0, 1] }[face as string] ?? [0, 0];
      return eyes(15.5, 2.3, (x) => circle(x + dx!, 15.5 + dy!, 1.1));
    }
  }
}

function drawBean(body: CharacterBody, figure: Figure): CharacterDrawing {
  const { legs, arms, raise, prop = 'translate(20 1) scale(0.95)' } = STANCES[figure.stance] ?? {};
  const figureTransform = figure.stance === 'topple' ? 'translate(0 7) rotate(90 16 22)' : raise;
  const bean = <BeanBody body={body} face={figure.face} legs={legs} arms={arms} />;
  return {
    viewBox: '0 0 32 36',
    drawing: (
      <>
        {figure.stance === 'busy' && (
          <g style={{ stroke: INK }} strokeWidth="1.2" strokeLinecap="round" opacity="0.45">
            <line x1="0.5" y1="15" x2="4" y2="15" />
            <line x1="0" y1="20" x2="4.5" y2="20" />
          </g>
        )}
        {figureTransform === undefined ? bean : <g transform={figureTransform}>{bean}</g>}
        {figure.prop !== null && <PropAt transform={prop} prop={figure.prop} tone={figure.tone} />}
      </>
    ),
  };
}

// -- Pebble: limbless, posing by squash and stretch, with a floating prop and a ground shadow. --------------------------

const squash = (x: number, y: number) => `translate(16 28.5) scale(${x} ${y}) translate(-16 -28.5)`;

const PEBBLE_POSTURES: Partial<Record<Stance, string>> = {
  tilt: 'rotate(-10 16 28.5)',
  busy: 'translate(16 28.5) skewX(-9) scale(0.95 1.06) translate(-16 -28.5)',
  hold: squash(0.97, 1.03),
  wave: `rotate(8 16 28.5) ${squash(0.95, 1.06)}`,
  hop: 'translate(0 -3.6)',
  sit: squash(1.08, 0.88),
  sleep: squash(1.16, 0.72),
  topple: 'translate(0 -1.5) rotate(90 16 19.75)',
  carry: squash(0.97, 1.02),
};

function PebbleFace({ face }: { face: Face }) {
  const at = [12.4, 19.6];
  const capsules = (dx: number, y: number, height: number, width = 2.2) => (
    <g style={{ fill: EYE }}>
      {at.map((x) => (
        <rect key={x} x={x + dx - width / 2} y={y} width={width} height={height} rx={Math.min(width, height) / 2} />
      ))}
    </g>
  );
  const lines = (draw: (x: number) => string) => <path d={at.map(draw).join('')} fill="none" style={{ stroke: EYE }} strokeWidth="1.6" strokeLinecap="round" />;
  switch (face) {
    case 'up':
      return capsules(0.4, 15.4, 3.6);
    case 'ahead':
      return capsules(1.5, 17, 4.4);
    case 'side':
      return capsules(-1.4, 17.2, 4.2);
    case 'down':
      return capsules(0, 19.2, 3.2);
    case 'focus':
      return capsules(0, 19, 1.7, 3.4);
    case 'half':
      return capsules(0, 19.6, 2.2, 2.6);
    case 'wide':
      return (
        <>
          <path d={at.map((x) => circle(x, 19, 2.4)).join('')} style={{ fill: EYE }} />
          <path d={at.map((x) => circle(x + 0.8, 18.2, 0.7)).join('')} className={BODY_CLASS} />
        </>
      );
    case 'happy':
      return lines((x) => `M${x - 1.9} 20.2 Q${x} 17.2 ${x + 1.9} 20.2`);
    case 'closed':
      return lines((x) => `M${x - 1.9} 19 Q${x} 21.2 ${x + 1.9} 19`);
    case 'crossed':
      return lines((x) => `M${x - 1.6} 17.6 L${x + 1.6} 20.8 M${x + 1.6} 17.6 L${x - 1.6} 20.8`);
    case 'blank':
      return <path d={at.map((x) => circle(x, 19.4, 0.95)).join('')} style={{ fill: EYE }} opacity="0.7" />;
    case 'puzzled':
      // One eye tall and looking up, the other squinting low.
      return (
        <g style={{ fill: EYE }}>
          <rect x={at[0]! - 0.7} y="15.6" width="2.2" height="4.6" rx="1.1" />
          <rect x={at[1]! - 1.5} y="19" width="3" height="1.7" rx="0.85" />
        </g>
      );
    default:
      return capsules(0, 17, 4.4);
  }
}

function drawPebble(body: CharacterBody, figure: Figure): CharacterDrawing {
  const { stance } = figure;
  return {
    viewBox: '0 0 32 32',
    drawing: (
      <>
        <ellipse cx="16" cy="29.8" rx={stance === 'hop' ? 7 : stance === 'topple' ? 9 : 10.5} ry="1.5" style={{ fill: INK }} opacity={stance === 'hop' ? 0.08 : 0.13} />
        <g transform={PEBBLE_POSTURES[stance]}>
          {body === 'bean' ? (
            <path d="M5 22 C5 14.5 9.5 11 16 11 C22.5 11 27 14.5 27 22 C27 26.5 23.5 28.5 16 28.5 C8.5 28.5 5 26.5 5 22 Z" className={BODY_CLASS} />
          ) : (
            <rect x="5" y="11.5" width="22" height="17" rx="5" className={BODY_CLASS} />
          )}
          <PebbleFace face={figure.face} />
        </g>
        {figure.prop !== null && <PropAt transform={stance === 'carry' ? 'translate(19.5 17) scale(0.85)' : 'translate(20.5 0) scale(0.9)'} prop={figure.prop} tone={figure.tone} />}
      </>
    ),
  };
}

// -- Pixel: a 14 by 13 robot on a hard grid, with a 6 by 6 sprite prop. --------------------------------------------------

/** B body, D ink, E and W paper, S and P the board's colour for the pose. */
type PixelPaint = 'B' | 'D' | 'E' | 'W' | 'S' | 'P';

const SPRITES: Record<Prop, readonly string[]> = {
  dots: ['....PP', '....PP', '..P...', '......', 'P.....', '......'],
  gear: ['P.PP.P', '.PPPP.', 'PPWWPP', 'PPWWPP', '.PPPP.', 'P.PP.P'],
  // Paper is outlined in ink, or it vanishes on a light tile and leaves a glyph (a book read as ±, a page as =). The
  // book's spine down its middle keeps it from reading as a phone, and its lines run across the pages: tall bars either
  // side of the spine would read as a pause sign, the board's own Paused.
  book: ['DDDDD.', 'PPDPP.', 'WWDWW.', 'PPDPP.', 'WWDWW.', 'DDDDD.'],
  pencil: ['....DD', '...PPD', '..PPP.', '.PPP..', 'WPP...', 'D.....'],
  flask: ['.DDDD.', '.DWWD.', '.DWWD.', 'DWPPWD', 'DPPPPD', 'DDDDDD'],
  magnifier: ['.DDD..', 'DWWWD.', 'DWWWD.', '.DDDP.', '....PP', '.....P'],
  wrench: ['...P.P', '...PPP', '..PPP.', '.PP...', 'PP....', 'P.....'],
  stopwatch: ['..DD..', '.PPPP.', 'PPWPPP', 'PPWWPP', 'PPPPPP', '.PPPP.'],
  docclock: ['DDDD..', 'DWWD..', 'DWWPP.', 'DWPWPP', 'DDPPPP', '...PP.'],
  doc: ['DDDDD.', 'DWWWD.', 'DPPWD.', 'DWWWD.', 'DPPPD.', 'DDDDD.'],
  bubble: ['PPPPPP', 'PPPPPP', 'PWPWPW', 'PPPPPP', '.PP...', '.P....'],
  hourglass: ['DDDDDD', '.WPPW.', '..PP..', '..WW..', '.WPPW.', 'DDDDDD'],
  tick: ['......', '.....P', '....PP', 'P..PP.', 'PPPP..', '.PP...'],
  mug: ['.D.D..', '......', 'PPPP..', 'PPPPD.', 'PPPPD.', 'PPPP..'],
  zz: ['...PPP', '....P.', '...PPP', 'PPP...', '.P....', 'PPP...'],
  alert: ['..PP..', '.PWWP.', '.PWWP.', 'PPWWPP', 'PPPPPP', 'PPWWPP'],
  boot: ['.P.P..', 'P....P', '......', 'P....P', '.P.P..', '......'],
  plug: ['......', 'DWWW..', 'DWWWDD', 'DWWW..', 'DWWWDD', '.....P'],
};

const GRID_WIDTH = 20;
const GRID_HEIGHT = 14;

/** The grid's cells for a pose, each a paint or empty. */
function pixelGrid(body: CharacterBody, { pose, face, stance, prop }: Figure): (PixelPaint | '.')[][] {
  const grid: (PixelPaint | '.')[][] = Array.from({ length: GRID_HEIGHT }, () => Array<PixelPaint | '.'>(GRID_WIDTH).fill('.'));
  const put = (row: number, column: number, paint: PixelPaint) => {
    if (grid[row]?.[column] !== undefined) grid[row]![column] = paint;
  };
  // A grid robot on its side would be tall and narrow, unlike any other pose: it slumps where it stands instead.
  const slumped = stance === 'sit' || stance === 'sleep' || stance === 'topple';
  const dy = stance === 'hop' ? -1 : slumped ? 1 : 0;
  // Its antenna light goes out when it sleeps or its daemon went away.
  const lightOff = stance === 'sleep' || pose === 'stopped-by-restart';
  const corner = body === 'bean' ? '..BBBBBBBBBB..' : '.BBBBBBBBBBBB.';
  const robot = ['..............', '......SS......', '......DD......', corner, '.BBBBBBBBBBBB.', '.BDDDDDDDDDDB.', '.BDDDDDDDDDDB.', '.BDDDDDDDDDDB.', '.BDDDDDDDDDDB.', '.BBBBBBBBBBBB.', corner];
  robot.forEach((line, row) =>
    [...line].forEach((cell, column) => {
      if (cell !== '.') put(row + dy, column, cell === 'S' && lightOff ? 'D' : (cell as PixelPaint));
    }),
  );
  const paint = (cells: readonly (readonly [number, number])[], ink: PixelPaint = 'E') => cells.forEach(([row, column]) => put(row + dy, column, ink));
  const pair = (rows: readonly number[], columns: readonly number[]) => rows.flatMap((row) => columns.map((column) => [row, column] as const));
  const EYES = [3, 4, 9, 10];
  switch (face) {
    case 'up':
      paint(pair([5, 6], EYES));
      break;
    case 'ahead':
      paint(pair([6, 7], [4, 5, 10, 11]));
      break;
    case 'side':
      paint(pair([6, 7], [2, 3, 8, 9]));
      break;
    case 'down':
      paint(pair([7, 8], EYES));
      break;
    case 'focus':
      paint(pair([7], EYES));
      paint([[6, 4], [6, 10]]);
      break;
    case 'wide':
      paint(pair([5, 6, 7, 8], EYES));
      break;
    case 'happy':
      paint([[6, 4], [6, 9], [7, 3], [7, 5], [7, 8], [7, 10]]);
      break;
    case 'half':
      paint(pair([7], EYES), 'B');
      paint(pair([8], EYES));
      break;
    case 'closed':
      paint(pair([8], EYES));
      break;
    case 'crossed':
      paint([[5, 3], [5, 5], [6, 4], [7, 3], [7, 5], [5, 8], [5, 10], [6, 9], [7, 8], [7, 10]], 'S');
      break;
    case 'blank':
      paint([[7, 3], [7, 9]]);
      break;
    case 'puzzled':
      paint(pair([5, 6], [3, 4]));
      paint(pair([8], [9, 10]));
      break;
    default:
      paint(pair([6, 7], EYES));
  }
  const LEG_COLUMNS = [3, 4, 9, 10];
  if (stance === 'busy') {
    paint(pair([11], LEG_COLUMNS), 'B');
    paint(pair([12], [2, 3, 10, 11]), 'D');
  } else if (stance === 'hop') {
    paint(pair([11], LEG_COLUMNS), 'D');
  } else if (!slumped) {
    pair([11], LEG_COLUMNS).forEach(([row, column]) => put(row, column, 'B'));
    pair([12], LEG_COLUMNS).forEach(([row, column]) => put(row, column, 'D'));
  }
  if (stance === 'wave') paint([[2, 13], [3, 13], [4, 13], [5, 13]], 'B');
  if (stance === 'hold') paint([[7, 13], [6, 13]], 'B');
  if (stance === 'carry') paint([[8, 13]], 'B');
  if (prop === null) return grid;
  const [propRow, propColumn] = stance === 'carry' ? [6, 14] : slumped ? [2, 14] : [0, 14];
  SPRITES[prop].forEach((line, row) =>
    [...line].forEach((cell, column) => {
      if (cell !== '.') put(propRow + row, propColumn + column, cell as PixelPaint);
    }),
  );
  return grid;
}

function drawPixel(body: CharacterBody, figure: Figure): CharacterDrawing {
  const { tone } = figure;
  // One path per paint, whatever the pose: a grid's worth of rects would be the costliest drawing on the board.
  const runs = new Map<PixelPaint, string>();
  pixelGrid(body, figure).forEach((line, row) => {
    for (let column = 0; column < GRID_WIDTH; ) {
      const paint = line[column]!;
      let run = 1;
      while (line[column + run] === paint) run++;
      if (paint !== '.') runs.set(paint, `${runs.get(paint) ?? ''}M${column} ${row}h${run}v1h-${run}z`);
      column += run;
    }
  });
  const paints: Record<Exclude<PixelPaint, 'B'>, string> = { D: INK, E: PAPER, W: PAPER, S: tone, P: tone };
  return {
    // With no prop, only as wide as the robot.
    viewBox: figure.prop === null ? '0 -2 14 16' : '0 -2 20 16',
    drawing: (
      <g shapeRendering="crispEdges">
        {[...runs].map(([paint, d]) => (
          <path key={paint} d={d} {...paintedAs(paint === 'B' ? undefined : paints[paint])} />
        ))}
      </g>
    ),
  };
}

const DRAWERS: Record<DrawnStyle, (body: CharacterBody, figure: Figure) => CharacterDrawing> = { bean: drawBean, pebble: drawPebble, pixel: drawPixel, soft: drawSoft, lamp: drawLamp };

const drawn = new Map<string, CharacterDrawing>();

/** The drawing kept under `key`, made by `draw` the first time it is asked for and the same elements from then on. */
function kept(key: string, draw: () => CharacterDrawing): CharacterDrawing {
  let drawing = drawn.get(key);
  if (drawing === undefined) {
    drawing = draw();
    drawn.set(key, drawing);
  }
  return drawing;
}

/** A pose in a style and body, with the face and prop the agent gave it if any. */
export const characterDrawing = (style: DrawnStyle, body: CharacterBody, pose: CharacterPose, face?: AgentFace, prop?: AgentProp): CharacterDrawing =>
  kept(`${style}/${body}/${pose}/${face ?? ''}/${prop ?? ''}`, () => DRAWERS[style](body, figureOf(pose, face, prop)));

/** A character standing at ease, in no state: who a message is from. */
export const standingDrawing = (style: DrawnStyle, body: CharacterBody): CharacterDrawing => kept(`${style}/${body}/standing`, () => DRAWERS[style](body, STANDING_FIGURE));

/** A Pixel character's height in px: its 16-row box at a whole number of device pixels on a Retina screen, so it never blurs. */
export function pixelSnapped(height: number): number {
  return Math.max(16, Math.round(height / 8) * 8);
}
