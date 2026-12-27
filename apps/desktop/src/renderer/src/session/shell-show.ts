/** Where a command is in the chat: its line, or the key of the closed fold that hides it (its chip stands beside that). */
export function findCall(log: Element, callId: string): { line: Element } | { foldedIn: string } | undefined {
  const line = [...log.querySelectorAll('[data-call]')].find((each) => each.getAttribute('data-call') === callId);
  if (line !== undefined) return { line };
  const chip = [...log.querySelectorAll('[data-shell]')].find((each) => each.getAttribute('data-shell') === callId);
  const foldedIn = chip?.closest('[data-folded-in]')?.getAttribute('data-folded-in');
  return foldedIn == null ? undefined : { foldedIn };
}
