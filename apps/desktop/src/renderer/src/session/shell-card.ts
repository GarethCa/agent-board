// The Background card, in the sidebar's Now or above the message box: whether it is open, and at which shell.

import { cardShells, shellBar, type Shell } from './shells';

/** What a chat tells of its shells: those whose state is known, and where its last message is. */
export interface ToldShells {
  list: Shell[];
  lastMessage: number;
}

export interface ShellCardState {
  open: boolean;
  /** The shell whose lines show; undefined once its row was pressed closed. */
  at?: string;
  /** The shells whose badges were pressed, listed until the card closes however old they are. */
  added?: string[];
  /** Where the last message was as the shells were last heard. */
  lastMessage?: number;
}

export const CLOSED_CARD: ShellCardState = { open: false };

export function closeCard({ lastMessage }: ShellCardState): ShellCardState {
  return { open: false, ...(lastMessage === undefined ? {} : { lastMessage }) };
}

/** The shell the card opens at from the bar: the first of those the bar's words are of. */
function firstAt(listed: Shell[]): string | undefined {
  const first = listed.find((shell) => shell.state === 'failed' && !shell.rerun) ?? listed.find((shell) => shell.state === 'running') ?? listed[0];
  return first?.id;
}

/** The shell whose lines show, of those listed: another than the card was at if that one is gone. */
export function openShellOf(card: ShellCardState, shells: Shell[]): string | undefined {
  if (!card.open || card.at === undefined) return undefined;
  const listed = cardShells(shells, card.added);
  return listed.some((shell) => shell.id === card.at) ? card.at : firstAt(listed);
}

export function pressBar(card: ShellCardState, shells: Shell[]): ShellCardState {
  return card.open ? closeCard(card) : { ...card, open: true, at: firstAt(cardShells(shells)) };
}

export function pressBadge(card: ShellCardState, id: string, shells: Shell[]): ShellCardState {
  return openShellOf(card, shells) === id ? closeCard(card) : { ...card, open: true, at: id, added: [...(card.added ?? []), id] };
}

export function pressRow(card: ShellCardState, id: string, shells: Shell[]): ShellCardState {
  return { ...card, at: openShellOf(card, shells) === id ? undefined : id };
}

/** The card once the chat has told its shells again: a new message closes it, unless a shell keeps the bar. */
export function heardShells(card: ShellCardState, { list, lastMessage }: ToldShells): ShellCardState {
  // Left open over nothing, it would come up by itself with the next shell.
  if (card.open && cardShells(list, card.added).length === 0) return { ...closeCard(card), lastMessage };
  if (card.lastMessage === lastMessage) return card;
  const said = card.lastMessage !== undefined && lastMessage > card.lastMessage;
  return { ...(said && shellBar(list) === undefined ? closeCard(card) : card), lastMessage };
}
