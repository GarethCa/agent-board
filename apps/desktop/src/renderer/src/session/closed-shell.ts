// A shell tab ends as it is closed, so reopening it makes a new shell: in the folder it was last in, with its name.
import { isOwnedBy, TILE_DELETE_UNDO_MS, type Shell, type ShellOwner } from '@agent-board/daemon/protocol';
import { paneLabel } from '../board/rename';
import { keysText } from '../keys/registry';
import type { ToastOptions } from '../ui';
import type { ClosedTab } from './closed-tabs';

export type ClosedShell = Extract<ClosedTab['tab'], { kind: 'shell' }>;

/** What is kept of a shell tab as it closes: its folder is that of its pane `sessionId`, the one last typed in. */
export function closedShell(shell: Shell, sessionId: string | undefined): ClosedShell {
  const paneName = shell.layout.type === 'pane' ? paneLabel(shell, shell.layout.sessionId) : undefined;
  return { kind: 'shell', folder: (sessionId === undefined ? undefined : shell.paneFolders[sessionId]) ?? shell.cwd, name: shell.name, ...(paneName === undefined ? {} : { paneName }) };
}

/**
 * A new shell among the owner's tabs, in place of the one closed. It runs no command, and a folder that has gone is not
 * made again: it fails instead. A name that can't be given back leaves it with the one it was made with.
 */
export async function openShellAgain(owner: ShellOwner, closed: ClosedShell): Promise<Shell> {
  const { shells } = window.agentBoard;
  const made = await shells.createTab(owner, { cwd: closed.folder });
  let named = made;
  try {
    const taken = made.name === closed.name || (await shells.list()).some((each) => each.id !== made.id && each.name === closed.name && (isOwnedBy(each, owner) || (owner.kind === 'shell' && each.id === owner.id)));
    if (!taken) named = await shells.setName(made.id, closed.name);
    if (closed.paneName !== undefined && made.layout.type === 'pane') named = await shells.setPaneName(made.id, made.layout.sessionId, closed.paneName);
  } catch {
    // It is open, which is what was asked for.
  }
  return named;
}

export type Toasts = { show(options: ToastOptions): unknown; dismiss(id: string): void };

/** One message at a time: the next shell closed takes the last one's place. */
const TOAST = 'closed shell';
/** The closed tab the message is about. */
let about: string | undefined;

/** As much of a tab's name as the message shows: a longer one would make it a block of text. */
const NAME_CHARS = 24;
const shortName = (name: string) => {
  const letters = [...name];
  return letters.length > NAME_CHARS ? `${letters.slice(0, NAME_CHARS - 1).join('').trimEnd()}…` : name;
};

/** A cut name ends in its own mark, so no full stop follows it. */
const closedSentence = (name: string) => `Closed ${name}${name.endsWith('…') ? '' : '.'}`;

/** Says a shell ended as its tab closed, and that Undo opens a new one. */
export function showShellClosed(toasts: Toasts, { id, label, undo }: { id: string; label: string; undo(): void }): void {
  about = id;
  // Off macOS there is none.
  const key = keysText('window.reopenTab')[0];
  toasts.show({
    id: TOAST,
    tone: 'success',
    message: `${closedSentence(shortName(label))} Undo opens a new, empty shell in its folder`,
    lingerMs: TILE_DELETE_UNDO_MS,
    action: { label: 'Undo', onClick: undo, ...(key === undefined ? {} : { shortcut: key }) },
  });
}

/** Takes the message away once the tab it is about was reopened another way. */
export function dismissShellClosed(toasts: Pick<Toasts, 'dismiss'>, id: string): void {
  if (about !== id) return;
  about = undefined;
  toasts.dismiss(TOAST);
}
