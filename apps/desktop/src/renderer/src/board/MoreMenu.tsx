import { MoreHorizontal } from 'lucide-react';
import { IconButton, Menu, type IconButtonProps, type MenuEntry } from '../ui';

/**
 * A ⋯ button and the menu it opens: an agent's, a tile's or a window's. `onOpen` is called as the menu opens;
 * `onCloseFocus` as it closes and gives focus back to the button, where `preventDefault()` keeps focus where it went.
 */
export function MoreMenu({
  entries,
  align = 'end',
  onOpen,
  onCloseFocus,
  ...button
}: { entries: MenuEntry[]; align?: 'start' | 'end'; onOpen?(): void; onCloseFocus?(event: Event): void } & Omit<IconButtonProps, 'icon'>) {
  return (
    <Menu align={align} entries={entries} onOpenChange={onOpen === undefined ? undefined : (open) => open && onOpen()} onCloseFocus={onCloseFocus}>
      <IconButton icon={<MoreHorizontal />} {...button} />
    </Menu>
  );
}
