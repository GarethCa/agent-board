// The board's view settings: what a double-click on a tile opens, how agent notes look, which connections and
// tethers are drawn, whether whiteboards show who drew what, whether terminals draw with the GPU, what an agent's tile shows, how a huddle opens, and when the chat's Expand all / Collapse all show. Kept in the daemon's view state, and held here once per window, so the board and the Settings window read
// and set the same values. Main tells every window of a change, so each follows live.
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { VIEW_KEYS } from '../../../shared/view-saver';
import { clickOpensFrom, type ClickOpens } from './click-opens';
import { connectionsViewFrom, tethersShownFrom, type ConnectionsView } from './connections-view';
import { agentNoteLookFrom, type AgentNoteLook } from './items/agent-note-look';
import { whiteboardMarksFrom } from './items/whiteboard-frame';
import { gpuTerminalsFrom } from '../session/terminal-gpu';
import { keepTerminalsFrom } from '../session/kept-terminals';
import { chatRunsShowFrom, type ChatRunsShow } from '../session/chat-runs-show';
import { sameLook, tileShowsFrom, type TileShows } from './tile-shows';
import { huddlesOpenAsFrom, type HuddlesOpenAs } from './huddle-view';
import { readingWidthFrom, type ReadingWidth } from '../doc/reading-width';

export interface ViewSettings {
  clickOpens: ClickOpens;
  connections: ConnectionsView;
  /** Whether the tethers (the Captain's, clocks' and agent notes' lines to their agents) are drawn. */
  tethers: boolean;
  /** Whether a whiteboard on the board shows who drew what on it. */
  whiteboardMarks: boolean;
  agentNoteLook: AgentNoteLook;
  gpuTerminals: boolean;
  keepTerminals: boolean;
  tileShows: TileShows;
  chatRunsShow: ChatRunsShow;
  /** How a huddle opens: its chat's terminal, or the clean card. */
  huddlesOpenAs: HuddlesOpenAs;
  /** How wide a Markdown document's text reads: in its column, or at the view's full width. */
  readingWidth: ReadingWidth;
}

export const DEFAULT_VIEW_SETTINGS: ViewSettings = {
  clickOpens: clickOpensFrom(undefined),
  connections: connectionsViewFrom(undefined),
  tethers: tethersShownFrom(undefined),
  whiteboardMarks: whiteboardMarksFrom(undefined),
  agentNoteLook: agentNoteLookFrom(undefined),
  gpuTerminals: gpuTerminalsFrom(undefined),
  keepTerminals: keepTerminalsFrom(undefined),
  tileShows: tileShowsFrom(undefined),
  chatRunsShow: chatRunsShowFrom(undefined),
  huddlesOpenAs: huddlesOpenAsFrom(undefined),
  readingWidth: readingWidthFrom(undefined),
};

/** Each setting's view state key and the reader of what was saved under it (read back untyped). */
const SETTINGS = {
  clickOpens: { key: VIEW_KEYS.clickOpens, from: clickOpensFrom },
  connections: { key: VIEW_KEYS.connections, from: connectionsViewFrom },
  tethers: { key: VIEW_KEYS.tethers, from: tethersShownFrom },
  whiteboardMarks: { key: VIEW_KEYS.whiteboardMarks, from: whiteboardMarksFrom },
  agentNoteLook: { key: VIEW_KEYS.agentNoteLook, from: agentNoteLookFrom },
  gpuTerminals: { key: VIEW_KEYS.gpuTerminals, from: gpuTerminalsFrom },
  keepTerminals: { key: VIEW_KEYS.keepTerminals, from: keepTerminalsFrom },
  tileShows: { key: VIEW_KEYS.tileShows, from: tileShowsFrom },
  chatRunsShow: { key: VIEW_KEYS.chatRunsShow, from: chatRunsShowFrom },
  huddlesOpenAs: { key: VIEW_KEYS.huddlesOpenAs, from: huddlesOpenAsFrom },
  readingWidth: { key: VIEW_KEYS.readingWidth, from: readingWidthFrom },
} as const;

let current: ViewSettings = DEFAULT_VIEW_SETTINGS;
/** Whether the saved settings have been read, for what must not act on a default the user changed. */
let loaded = false;
const listeners = new Set<() => void>();

/** Whether a setting holds the same value: the tile look, an object, by its parts. */
function same<Name extends keyof ViewSettings>(name: Name, a: ViewSettings[Name], b: ViewSettings[Name]): boolean {
  return name === 'tileShows' ? sameLook(a as TileShows, b as TileShows) : a === b;
}

/** Holds `next`, and tells the subscribers if any setting differs: `current` is a new object only then. */
function update(next: Partial<ViewSettings>): void {
  const merged = { ...current, ...next };
  if ((Object.keys(merged) as (keyof ViewSettings)[]).every((name) => same(name, merged[name], current[name]))) return;
  current = merged;
  for (const listener of listeners) listener();
}

export function viewSettings(): ViewSettings {
  return current;
}

/** Sets one setting, here at once and saved for every window. */
export function setViewSetting<Name extends keyof ViewSettings>(name: Name, value: ViewSettings[Name]): void {
  update({ [name]: value });
  void window.agentBoard.view.set(SETTINGS[name].key, value).catch(() => {});
}

/** Holds settings as the board read them with its view state, without saving them back. */
export function restoreViewSettings(saved: Partial<Record<keyof ViewSettings, unknown>>): void {
  const next: Partial<ViewSettings> = {};
  for (const name of Object.keys(SETTINGS) as (keyof ViewSettings)[]) {
    if (name in saved) Object.assign(next, { [name]: SETTINGS[name].from(saved[name]) });
  }
  update(next);
}

/** Reads the saved settings now, and holds each change another window makes. Returns the function that stops following. */
export function followViewSettings(): () => void {
  void Promise.all(
    (Object.keys(SETTINGS) as (keyof ViewSettings)[]).map((name) => window.agentBoard.view.get(SETTINGS[name].key).then((saved) => [name, saved] as const)),
  ).then(
    (read) => restoreViewSettings(Object.fromEntries(read)),
    () => {},
  ).finally(() => {
    loaded = true;
    for (const listener of listeners) listener();
  });
  return window.agentBoard.view.onChanged((key, value) => {
    const name = (Object.keys(SETTINGS) as (keyof ViewSettings)[]).find((each) => SETTINGS[each].key === key);
    if (name !== undefined) restoreViewSettings({ [name]: value });
  });
}

/** Calls `listener` at each change of a setting, for what outlives every component that reads them. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the saved settings have been read (or failed to be), for what must not act on a default. */
export function viewSettingsLoaded(): boolean {
  return loaded;
}

/** Whether the saved settings have been read, for a component that must not act on a default. */
export function useViewSettingsLoaded(): boolean {
  return useSyncExternalStore(subscribe, viewSettingsLoaded, viewSettingsLoaded);
}

const tileShowsNow = () => current.tileShows;

/** Parts a gallery turns on for the tiles inside it, over the window's settings: a gallery about chips shows its chips. */
export const TileShowsOverride = createContext<Partial<TileShows> | null>(null);

/** What an agent's tile shows, for a tile: it draws again only when the look changes, not on any other setting. */
export function useTileShows(): TileShows {
  const held = useSyncExternalStore(subscribe, tileShowsNow, tileShowsNow);
  const over = useContext(TileShowsOverride);
  return useMemo(() => (over ? { ...held, ...over } : held), [held, over]);
}

const chatRunsShowNow = () => current.chatRunsShow;

/** When the chat's Expand all / Collapse all show, for a session window: it draws again only when that changes. */
export function useChatRunsShow(): ChatRunsShow {
  return useSyncExternalStore(subscribe, chatRunsShowNow, chatRunsShowNow);
}

const readingWidthNow = () => current.readingWidth;

/** How wide a Markdown document's column reads, for its view: it draws again only when that changes. */
export function useReadingWidth(): ReadingWidth {
  return useSyncExternalStore(subscribe, readingWidthNow, readingWidthNow);
}

/** The settings, for a component that shows them; rendered to markup (as the tile tests do), the ones held now. */
export function useViewSettings(): ViewSettings {
  return useSyncExternalStore(subscribe, viewSettings, viewSettings);
}
