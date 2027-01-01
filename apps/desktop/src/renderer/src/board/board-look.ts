// The picks of how the board is drawn that this window keeps for itself, saved with the daemon too, which tells its other
// clients (`look.get`). Nothing here reads them back: each setting stays where it is kept.
import type { Appearance } from '../../../shared/appearance';
import { VIEW_KEYS } from '../../../shared/view-saver';
import { followSetting, type FollowedSetting } from '../follow-setting';
import { characterStyleNow, onCharacterStyle } from './characters';
import { onTileDesign, tileDesignNow } from './tile-design';

interface LookSource {
  appearance: FollowedSetting<Appearance>;
  view: { set(key: string, value: unknown): Promise<unknown> };
}

/** Saves the look as the window opens, and at each change of it here or in another window. Returns a stop function. */
export function followBoardLook({ appearance, view }: LookSource = window.agentBoard): () => void {
  let picked: Appearance | undefined;
  let saved: string | undefined;
  const save = () => {
    if (picked === undefined) return;
    const look = { tileDesign: tileDesignNow(), characters: characterStyleNow(), appearance: { mode: picked.mode, theme: picked.theme } };
    const text = JSON.stringify(look);
    if (text === saved) return;
    saved = text;
    // One that didn't reach the daemon goes with the next change, or as the app next opens.
    view.set(VIEW_KEYS.boardLook, look).catch(() => {
      if (saved === text) saved = undefined;
    });
  };
  const stops = [
    onTileDesign(save),
    onCharacterStyle(save),
    // Until main answers, or if it can't, nothing is saved but from the next pick on.
    followSetting(appearance, (next) => {
      picked = next;
      save();
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
