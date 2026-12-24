// How a whiteboard's frame on the board is drawn. No React here, so it is unit-tested.

/** As small as its frame goes: its head and a little of what is drawn. */
export const WHITEBOARD_MIN_SIZE = { width: 240, height: 160 };

/** In full; from further out its canvas, faint, under its name at a size that stays readable; or only its icon. */
export type FrameLook = 'full' | 'named' | 'icon';

/** Below this zoom the header is too small to read, and the name takes its place at the foot. */
const NAMED_ZOOM = 0.6;
/** Below this zoom a frame is too small for a name, and what is on it isn't drawn. */
const ICON_ZOOM = 0.2;

export function frameLook(zoom: number): FrameLook {
  if (zoom < ICON_ZOOM) return 'icon';
  return zoom < NAMED_ZOOM ? 'named' : 'full';
}

/** How long the board's camera has been still before a frame draws what is on it. */
export const STILL_MS = 150;

/** What `onceStill` follows of the board's canvas: where its camera is. */
interface Camera {
  getState(): { transform: readonly number[] };
  subscribe(onChange: () => void): () => void;
}

/**
 * Calls `run` once `camera` has been still for `STILL_MS`; the answer calls it off. Many whiteboards coming into view
 * in one pan or pinch would each put a canvas on the page while it moves, and every step after would cost more.
 */
export function onceStill(camera: Camera, run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let last = camera.getState().transform;
  const stop = () => {
    clearTimeout(timer);
    leave();
  };
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stop();
      run();
    }, STILL_MS);
  };
  const leave = camera.subscribe(() => {
    const { transform } = camera.getState();
    if (transform.every((value, index) => value === last[index])) return;
    last = transform;
    wait();
  });
  wait();
  return stop;
}

export const itemsText = (count: number): string => (count === 0 ? 'Empty' : count === 1 ? '1 item' : `${count} items`);

/** Whether whiteboards on the board show who drew what (as saved): off unless turned on. */
export const whiteboardMarksFrom = (saved: unknown): boolean => saved === true;
