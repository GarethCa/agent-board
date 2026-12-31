// What every style draws a character with: its paints, its props and what a drawing is.

import type { ReactNode } from 'react';

/** A character's body: round for Claude, square for Codex. */
export type CharacterBody = 'bean' | 'block';

/** A drawing and the box it is drawn in. */
export interface CharacterDrawing {
  /** `x y width height`. */
  viewBox: string;
  drawing: ReactNode;
}

export type Prop =
  | 'boot'
  | 'dots'
  | 'gear'
  | 'book'
  | 'pencil'
  | 'flask'
  | 'magnifier'
  | 'wrench'
  | 'stopwatch'
  | 'docclock'
  | 'doc'
  | 'bubble'
  | 'hourglass'
  | 'tick'
  | 'mug'
  | 'zz'
  | 'alert'
  | 'plug';

// Paint comes from theme tokens, set through `style` because presentation attributes can't hold var().
export const INK = 'var(--figure-ink)';
export const PAPER = 'var(--figure-paper)';
/** A body's paint, one for every harness and design (app.css). */
export const BODY_CLASS = 'character-body';
export const EYE = 'var(--figure-eye)';

export const WORK = 'var(--accent)';
export const NEEDS_YOU = 'var(--state-waiting)';
export const LIMIT = 'var(--state-rate-limited)';
export const FAILED = 'var(--state-failed)';
export const DONE = 'var(--state-done)';
export const COMMAND = 'var(--state-on-command)';
export const FLOW = 'var(--state-handing-off-ink)';
export const PAUSED = 'var(--state-hibernated)';
export const RESTING = 'var(--state-stopped-by-restart)';

/** A prop in its 12 by 12 box: outlines in ink, fills in paper and the board's colour for the pose. */
function propDrawing(prop: Prop, tone: string): ReactNode {
  const hair = { strokeWidth: 0.9 };
  switch (prop) {
    case 'dots':
      return (
        <g style={{ fill: tone }}>
          <circle cx="2" cy="10" r="1.2" />
          <circle cx="5.6" cy="6.6" r="1.5" />
          <circle cx="9.6" cy="2.8" r="1.9" />
        </g>
      );
    case 'gear':
      return (
        <>
          <circle cx="6" cy="6" r="4.4" fill="none" style={{ stroke: tone }} strokeWidth="2.4" strokeDasharray="2.1 1.75" />
          <circle cx="6" cy="6" r="3.2" style={{ fill: tone }} />
          <circle cx="6" cy="6" r="1.2" style={{ fill: PAPER }} />
        </>
      );
    case 'book':
      return (
        <>
          <path d="M0.8 2.6 Q3.4 1.6 6 3.2 Q8.6 1.6 11.2 2.6 V10.2 Q8.6 9.2 6 10.8 Q3.4 9.2 0.8 10.2 Z" style={{ fill: PAPER, stroke: INK }} {...hair} strokeLinejoin="round" />
          <path d="M6 3.2 V10.8" style={{ stroke: INK }} strokeWidth="0.8" />
          <path d="M2.2 5 Q3.6 4.5 4.8 5.2 M2.2 7 Q3.6 6.5 4.8 7.2 M7.2 5.2 Q8.4 4.5 9.8 5 M7.2 7.2 Q8.4 6.5 9.8 7" fill="none" style={{ stroke: tone }} strokeWidth="0.8" strokeLinecap="round" />
        </>
      );
    case 'pencil':
      return (
        <>
          <path d="M1.4 10.6 L2 7.8 L8.4 1.4 L10.6 3.6 L4.2 10 Z" style={{ fill: tone, stroke: INK }} {...hair} strokeLinejoin="round" />
          <path d="M1.4 10.6 L2 7.8 L4.2 10 Z" style={{ fill: PAPER, stroke: INK }} {...hair} strokeLinejoin="round" />
          <path d="M7.2 2.6 L9.4 4.8" style={{ stroke: INK }} strokeWidth="0.8" />
        </>
      );
    case 'flask': {
      const outline = 'M4.6 1.2 V4.8 L1.6 9.8 Q1.1 11 2.4 11 H9.6 Q10.9 11 10.4 9.8 L7.4 4.8 V1.2';
      return (
        <>
          <path d={outline} style={{ fill: PAPER }} />
          <path d="M3 7.6 H9 L10.4 9.8 Q10.9 11 9.6 11 H2.4 Q1.1 11 1.6 9.8 Z" style={{ fill: tone }} />
          <path d={outline} fill="none" style={{ stroke: INK }} {...hair} strokeLinejoin="round" />
          <path d="M3.8 1.2 H8.2" style={{ stroke: INK }} {...hair} strokeLinecap="round" />
          <circle cx="5.2" cy="9.3" r="0.75" style={{ fill: PAPER }} />
        </>
      );
    }
    case 'magnifier':
      return (
        <>
          <circle cx="4.8" cy="4.8" r="3.6" style={{ fill: PAPER, stroke: INK }} strokeWidth="1.1" />
          <path d="M7.4 7.4 L11 11" style={{ stroke: tone }} strokeWidth="1.9" strokeLinecap="round" />
        </>
      );
    case 'wrench':
      return (
        <>
          <path
            d="M8.9 0.9 A3.1 3.1 0 0 0 6.4 5 L1.3 10.1 A1.1 1.1 0 0 0 2.9 11.7 L8 6.6 A3.1 3.1 0 0 0 12 4.2 L10.1 4.9 L8.4 3.6 L9.6 1.2 Z"
            style={{ fill: tone, stroke: INK }}
            strokeWidth="0.8"
            strokeLinejoin="round"
          />
        </>
      );
    case 'stopwatch':
      return (
        <>
          <path d="M6 0.8 V2.5 M4.6 0.8 H7.4" style={{ stroke: INK }} {...hair} strokeLinecap="round" />
          <circle cx="6" cy="7" r="4.4" style={{ fill: tone, stroke: INK }} {...hair} />
          <path d="M6 7 V4.3 M6 7 L8 8.2" style={{ stroke: PAPER }} strokeWidth="1.1" strokeLinecap="round" />
        </>
      );
    case 'docclock':
      return (
        <>
          <rect x="0.8" y="0.8" width="7.4" height="9.6" rx="1" style={{ fill: PAPER, stroke: INK }} {...hair} />
          <path d="M2.4 3.4 H6.6 M2.4 5.4 H6.6 M2.4 7.4 H4.6" style={{ stroke: INK }} strokeWidth="0.7" opacity="0.6" />
          <circle cx="8.6" cy="8.4" r="3" style={{ fill: tone, stroke: PAPER }} strokeWidth="0.8" />
          <path d="M8.6 8.4 V6.8 M8.6 8.4 L9.7 9" style={{ stroke: PAPER }} strokeWidth="0.8" strokeLinecap="round" />
        </>
      );
    case 'doc':
      return (
        <>
          <rect x="2" y="0.8" width="8" height="10.4" rx="1" style={{ fill: PAPER, stroke: INK }} {...hair} />
          <path d="M3.8 3.6 H8.2 M3.8 5.8 H8.2 M3.8 8 H6.4" style={{ stroke: tone }} strokeWidth="0.9" strokeLinecap="round" />
        </>
      );
    case 'bubble':
      return (
        <>
          <path d="M2.6 1 H9.4 A2.1 2.1 0 0 1 11.5 3.1 V7 A2.1 2.1 0 0 1 9.4 9.1 H5.4 L2.6 11.4 V9.1 A2.1 2.1 0 0 1 0.5 7 V3.1 A2.1 2.1 0 0 1 2.6 1 Z" style={{ fill: tone }} />
          <g style={{ fill: PAPER }}>
            <circle cx="3.6" cy="5.05" r="0.95" />
            <circle cx="6" cy="5.05" r="0.95" />
            <circle cx="8.4" cy="5.05" r="0.95" />
          </g>
        </>
      );
    case 'hourglass':
      return (
        <>
          <path d="M2.4 1 H9.6 L6 6 L9.6 11 H2.4 L6 6 Z" style={{ fill: PAPER, stroke: INK }} {...hair} strokeLinejoin="round" />
          <path d="M3.9 10.2 H8.1 L6 7.6 Z" style={{ fill: tone }} />
          <path d="M4.4 2.6 H7.6 L6 4.6 Z" style={{ fill: tone }} opacity="0.55" />
        </>
      );
    case 'tick':
      return (
        <>
          <circle cx="6" cy="6" r="5.2" style={{ fill: tone }} />
          <path d="M3.5 6.2 L5.2 7.9 L8.6 4.3" fill="none" style={{ stroke: PAPER }} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case 'mug':
      return (
        <>
          <path d="M3.8 0.8 Q4.6 1.8 3.8 2.8 M6.4 0.8 Q7.2 1.8 6.4 2.8" fill="none" style={{ stroke: INK }} strokeWidth="0.8" strokeLinecap="round" opacity="0.55" />
          <path d="M8.8 6 H9.6 A1.5 1.5 0 0 1 9.6 9 H8.8" fill="none" style={{ stroke: INK }} {...hair} />
          <rect x="1.6" y="4.4" width="7.2" height="6.8" rx="1.4" style={{ fill: tone, stroke: INK }} {...hair} />
        </>
      );
    case 'zz':
      return (
        <g fill="none" style={{ stroke: tone }} strokeLinecap="round" strokeLinejoin="round">
          <path d="M1 5.4 H5 L1 10.4 H5" strokeWidth="1.4" />
          <path d="M7 1.4 H10.4 L7 5.2 H10.4" strokeWidth="1.2" />
        </g>
      );
    case 'alert':
      return (
        <>
          <circle cx="6" cy="6" r="5.2" style={{ fill: tone }} />
          <rect x="5.2" y="2.6" width="1.6" height="4.6" rx="0.8" style={{ fill: PAPER }} />
          <circle cx="6" cy="9" r="0.95" style={{ fill: PAPER }} />
        </>
      );
    case 'boot':
      return (
        <>
          <circle cx="6" cy="6" r="4.4" fill="none" style={{ stroke: tone }} strokeWidth="1.4" strokeDasharray="2.2 1.8" strokeLinecap="round" />
          <circle cx="6" cy="6" r="1.4" style={{ fill: tone }} />
        </>
      );
    case 'plug':
      return (
        <>
          <path d="M0.6 6 H2.4" style={{ stroke: INK }} strokeWidth="1" strokeLinecap="round" />
          <rect x="2.4" y="3.6" width="4.2" height="4.8" rx="1" style={{ fill: PAPER, stroke: INK }} {...hair} />
          <path d="M6.6 4.8 H8.2 M6.6 7.2 H8.2" style={{ stroke: INK }} {...hair} strokeLinecap="round" />
          <path d="M10.6 2.8 V9.2" style={{ stroke: tone }} strokeWidth="1.4" strokeLinecap="round" />
        </>
      );
  }
}

/** The prop group; a handed-off doc can be dropped, and one that `moves` has a group of its own to move in (app.css). */
export function PropAt({ transform, prop, tone, moves = false }: { transform: string; prop: Prop; tone: string; moves?: boolean }) {
  return (
    <g className={prop === 'doc' ? 'character-doc' : undefined} transform={transform}>
      {moves ? (
        <g className="figure-prop" data-holds={prop}>
          {propDrawing(prop, tone)}
        </g>
      ) : (
        propDrawing(prop, tone)
      )}
    </g>
  );
}
