import type { ReactElement } from 'react';
import { PanelRight, SquareTerminal } from 'lucide-react';
import { keyText } from '../keys/registry';
import { Menu, type MenuEntry } from '../ui';

/** What the split icon can open beside what shows, in a pop-up or a session window. */
export interface SplitOffers {
  /** Opens a new shell beside it, as ⌘D does; undefined where no shell can open. */
  newShell: (() => void) | undefined;
  /** The sessions it can open beside it. */
  sessions: readonly { key: string; label: string; open(): void }[];
}

/** The split icon's rows; none where there is nothing to open beside, which has no icon. */
export function splitRows({ newShell, sessions }: SplitOffers): MenuEntry[] {
  if (newShell === undefined && sessions.length === 0) return [];
  return [
    ...(newShell === undefined ? [] : [{ label: 'New shell beside', icon: <SquareTerminal />, shortcut: keyText('window.splitBeside'), onSelect: newShell }]),
    {
      label: 'Another session beside',
      icon: <PanelRight />,
      disabled: sessions.length === 0,
      ...(sessions.length === 0 && { hint: 'No other session here to open' }),
      entries: sessions.map(({ key, label, open }) => ({ id: key, label, onSelect: open })),
    },
  ];
}

/** The split icon's menu, the same in a pop-up and a session window; `children` is the icon. */
export function SplitMenu({ children, ...offers }: SplitOffers & { children: ReactElement }) {
  const entries = splitRows(offers);
  if (entries.length === 0) return null;
  return (
    // This comes a moment after the menu has gone: what was picked may be open by then, with the keys its own.
    <Menu align="end" entries={entries} onCloseFocus={(event) => document.activeElement !== document.body && event.preventDefault()}>
      {children}
    </Menu>
  );
}
