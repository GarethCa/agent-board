import { VIEW_KEYS } from '../../../shared/view-saver';

// When the one-time hint that there can be more than one board shows: once, on an install that was used before it
// had boards.

/**
 * The view state key the one camera was kept under before there were boards. The old app saved it once the camera
 * moved; the boards migration copies it to My board's own key and leaves it here on purpose, for this hint, and nothing
 * writes it since. So an install that had a board before there were several has it (unless its camera never moved, which
 * goes without the hint), and a fresh install, which starts on My board too, never does.
 */
export const OLD_CAMERA_KEY = 'viewport';

/** What the hint does, from what was saved and how many boards there are. */
export function boardsHint({ seen, oldCamera, boards }: { seen: unknown; oldCamera: unknown; boards: number }): { show: boolean; markSeen: boolean } {
  if (seen === true || oldCamera === null || oldCamera === undefined || boards === 0) return { show: false, markSeen: false };
  // Someone who has made a second board already knows: put the hint away for good, unshown.
  if (boards > 1) return { show: false, markSeen: true };
  // Saved as it shows, so it never shows again, even if the app quits before it is answered.
  return { show: true, markSeen: true };
}

/** Where the hint's state is read from and saved: the app's view state. */
export interface HintView {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

/**
 * Whether to show the hint now, with `boards` listed: reads what was saved, and saves it seen when `boardsHint` says so.
 * Unread, it doesn't show (it may another time); unsaved, it still shows this once.
 */
export async function askBoardsHint(view: HintView, boards: number): Promise<boolean> {
  let seen: unknown;
  let oldCamera: unknown;
  try {
    [seen, oldCamera] = await Promise.all([view.get(VIEW_KEYS.boardsHint), view.get(OLD_CAMERA_KEY)]);
  } catch {
    return false;
  }
  const { show, markSeen } = boardsHint({ seen, oldCamera, boards });
  if (markSeen) await view.set(VIEW_KEYS.boardsHint, true).catch(() => undefined);
  return show;
}
