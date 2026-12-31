// The rows a tab's right-click menu has for the sides of an agent's screen: the way to split it without a mouse.
import { createContext, useContext, type ReactNode } from 'react';
import { Columns2, Maximize2, Minimize2, PanelBottom, PanelLeft, PanelRight, PanelTop } from 'lucide-react';
import type { MenuEntry } from '../ui';
import { binding, chordText, keyText } from '../keys/registry';
import { NO_ROOM, type NoRoom, type SideChoices } from './side-room';

/** What the menu of the tab `id` offers: nothing in a window with no sides of this kind. */
export const SidesContext = createContext<(id: string) => SideChoices | undefined>(() => undefined);

const SPLITS = {
  right: { label: 'Split right', icon: <PanelRight />, arrow: '→' },
  left: { label: 'Split left', icon: <PanelLeft />, arrow: '←' },
  bottom: { label: 'Split down', icon: <PanelBottom />, arrow: '↓' },
  top: { label: 'Split up', icon: <PanelTop />, arrow: '↑' },
};

/** Why a row is dimmed, in the place of its key. */
const WHY: Record<NoRoom | 'only', string> = {
  [NO_ROOM.sides]: 'Four is the most',
  [NO_ROOM.columns]: 'Needs 40 columns',
  [NO_ROOM.lines]: 'Needs 10 lines',
  only: 'Only tab',
};

/** The key that moves a tab the way `arrow` points. */
const moveKey = (arrow: string) => chordText({ ...binding('window.moveTab').keys[0]!, text: arrow });

export function sideEntries({ splits, half, bigger }: Omit<SideChoices, 'menuClosed'>): MenuEntry[] {
  const row = (label: string, icon: ReactNode, why: NoRoom | 'only' | undefined, onSelect: () => void, shortcut?: string): MenuEntry =>
    why === undefined ? { label, icon, shortcut, onSelect } : { label, icon, disabled: true, detail: WHY[why], onSelect };
  return [
    ...splits.map(({ edge, why, moves, open }) => row(SPLITS[edge].label, SPLITS[edge].icon, why, open, moves ? undefined : moveKey(SPLITS[edge].arrow))),
    ...(half === undefined ? [] : [row('Chat and terminal side by side', <Columns2 />, half.why, half.open)]),
    ...(bigger === undefined ? [] : [row(bigger.on ? 'Show all sides' : 'Make this side bigger', bigger.on ? <Minimize2 /> : <Maximize2 />, undefined, bigger.toggle, keyText('window.biggerSide'))]),
  ];
}

/** The rows for the tab `id`, as its menu opens, and what the menu does with the typing as it closes. */
export function useSideEntries(id: string): { entries: MenuEntry[]; onCloseFocus: (() => void) | undefined } {
  const choices = useContext(SidesContext)(id);
  return { entries: choices === undefined ? [] : sideEntries(choices), onCloseFocus: choices?.menuClosed };
}
