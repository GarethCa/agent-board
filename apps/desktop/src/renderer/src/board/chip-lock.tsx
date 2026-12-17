import { createContext, useContext, useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Menu } from '../ui';

const Locked = createContext(false);

/**
 * Locks every chip in it, and the ✕ of an issue picked, while a start is under way: what is starting is settled, so an error then is about what the
 * chips show. New agent and the box a crew starts from both wrap their chips in one.
 */
export function ChipLock({ locked, children }: { locked: boolean; children: ReactNode }) {
  return <Locked value={locked}>{children}</Locked>;
}

/** Whether the chips round this one are locked. */
export const useChipsLocked = (): boolean => useContext(Locked);

type OpenState = [open: boolean, setOpen: (open: boolean) => void];

/** Whether a chip's menu or card is open. A start, which a key can make from inside one, closes it, and it stays closed. */
export function useChipOpen(given?: OpenState): OpenState {
  const locked = useChipsLocked();
  const own = useState(false);
  const [open, setOpen] = given ?? own;
  useEffect(() => {
    if (locked && open) setOpen(false);
  }, [locked, open, setOpen]);
  return [open && !locked, setOpen];
}

/** The menu a chip opens. */
export function ChipMenu(props: Omit<ComponentProps<typeof Menu>, 'open' | 'onOpenChange'>) {
  const [open, setOpen] = useChipOpen();
  return <Menu {...props} open={open} onOpenChange={setOpen} />;
}
