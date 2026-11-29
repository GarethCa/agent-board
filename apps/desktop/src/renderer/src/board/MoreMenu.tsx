import { MoreHorizontal } from 'lucide-react';
import { IconButton, Menu, type IconButtonProps, type MenuEntry } from '../ui';

/** A ⋯ button and the menu it opens: an agent's, a tile's or a window's. `onOpen` is called as the menu opens. */
export function MoreMenu({ entries, align = 'end', onOpen, ...button }: { entries: MenuEntry[]; align?: 'start' | 'end'; onOpen?(): void } & Omit<IconButtonProps, 'icon'>) {
  return (
    <Menu align={align} entries={entries} onOpenChange={onOpen === undefined ? undefined : (open) => open && onOpen()}>
      <IconButton icon={<MoreHorizontal />} {...button} />
    </Menu>
  );
}
