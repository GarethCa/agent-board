// Which parts of the board show: one saved choice, behind Settings › Board › What shows, the eye menu and the menu bar's
// View › Show, the same on every board and window. The parts and the levels are in parts-shown.ts.
import { useMemo, useSyncExternalStore } from 'react';
import { DEFAULT_DOCK, type DockMode } from '../../../shared/dock';
import { useDock } from '../dock';
import { controlsAway, subscribeAway, useControlsAway } from './controls-away';
import { HIDEABLE_PARTS, OWN_SETTING, isHideable, isOwnMix, partsAt, partsShown, sameParts, type Level, type ListedPart, type OwnPart, type PartsShown, type SwitchedPart } from './parts-shown';
import { DEFAULT_VIEW_SETTINGS, setViewSetting, subscribe, useViewSettings, viewSettings } from './view-settings';

const setDock = (dock: DockMode) => void window.agentBoard.dock.set(dock).catch(() => {});

/** Turns one part on or off, for every board and window. */
export function setPart(part: SwitchedPart | 'captain', on: boolean): void {
  if (part === 'captain') return setViewSetting('captain', on);
  if (!isHideable(part)) return setViewSetting(OWN_SETTING[part], on);
  const { hiddenParts } = viewSettings();
  if (hiddenParts.includes(part) === !on) return;
  setViewSetting('hiddenParts', HIDEABLE_PARTS.filter((each) => (each === part ? !on : hiddenParts.includes(each))));
}

/** Shows exactly `next`, saving only what differs from `now`. */
function setParts(now: PartsShown, next: PartsShown): void {
  setViewSetting('hiddenParts', HIDEABLE_PARTS.filter((part) => !next[part]));
  for (const part of Object.keys(OWN_SETTING) as OwnPart[]) if (now[part] !== next[part]) setPart(part, next[part]);
  if (now.dock !== next.dock) setDock(next.dock);
}

/** What shows to a new user. It is no level, but no mix they made either, so it is never saved as one. */
const STARTING_PARTS = partsShown(DEFAULT_VIEW_SETTINGS, DEFAULT_DOCK);

/**
 * Goes to a level, or back to the user's own mix. A mix left for a level is kept, to come back to, and parts changed at
 * a level don't replace it. With none kept, the starting parts are what to come back to, until a part is changed.
 */
export function pickLevel(now: PartsShown, to: Level | 'mix'): void {
  const settings = viewSettings();
  const own = isOwnMix(now, settings);
  if (to === 'mix') {
    // A level's dock is on: with no mix kept, it stays as it is.
    if (!own) setParts(now, settings.myMix ?? { ...STARTING_PARTS, dock: now.dock });
    setViewSetting('fromLevel', false);
    return;
  }
  if (own && (settings.myMix !== null || !sameParts(now, STARTING_PARTS))) setViewSetting('myMix', now);
  setViewSetting('fromLevel', true);
  setParts(now, partsAt(to, now.dock));
}

/** Turns the dock off, or on again holding everything: what it holds is picked in Settings. */
export const setDockShown = (on: boolean) => setDock(on ? DEFAULT_DOCK : 'off');

/** Hides one part, as a right-click on it does. Returns the undo, which puts it back as it was: `dock` is what the dock holds now. */
export function hidePart(part: ListedPart, dock: DockMode): () => void {
  if (part === 'dock') {
    setDock('off');
    return () => setDock(dock);
  }
  setPart(part, false);
  return () => setPart(part, true);
}

/** What shows now, for a component that offers the parts. */
export function usePartsShown(): PartsShown {
  const settings = useViewSettings();
  const dock = useDock();
  return useMemo(() => partsShown(settings, dock), [settings, dock]);
}

/** What each listed part is now, the Captain too, for the lists of them all. */
export function useListedParts(): PartsShown & { captain: boolean } {
  const shown = usePartsShown();
  const captain = usePart('captain');
  return { ...shown, captain };
}

/** Whether one part shows, for a component that draws again only when that one changes. */
export function usePart(part: SwitchedPart | 'captain'): boolean {
  const now = () => (part === 'captain' ? viewSettings().captain : isHideable(part) ? !viewSettings().hiddenParts.includes(part) : viewSettings()[OWN_SETTING[part]]);
  return useSyncExternalStore(subscribe, now, now);
}

/** Whether a part drawn on the board itself, not on an island, is drawn now: it is on, and the controls aren't all away. */
export function usePartDrawn(part: 'zoneButtons' | 'tethers' | 'marks'): boolean {
  const on = usePart(part);
  return !useControlsAway() && on;
}

/** Marks the page while tile footers are off, or all the controls away (`data-no-footers`), for the rules in app.css that hide them. */
export function followFootersMark(root: { toggleAttribute(name: string, on: boolean): unknown } = document.documentElement): () => void {
  const show = () => root.toggleAttribute('data-no-footers', controlsAway() || viewSettings().hiddenParts.includes('footers'));
  show();
  const stops = [subscribe(show), subscribeAway(show)];
  return () => stops.forEach((stop) => stop());
}
