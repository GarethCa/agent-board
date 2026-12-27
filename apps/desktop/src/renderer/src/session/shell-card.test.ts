import { describe, expect, test } from 'vitest';
import { CLOSED_CARD, closeCard, heardShells, openShellOf, pressBadge, pressBar, pressRow, type ShellCardState } from './shell-card';
import { cardShells, type CommandShell, type Shell } from './shells';

const shell = (id: string, over: Partial<CommandShell> = {}): Shell => ({ kind: 'shell', id, toolUseId: id, command: `pnpm ${id}`, state: 'running', inChat: true, recent: true, rerun: false, ...over });
const old = shell('old', { state: 'finished', recent: false });
const seed = shell('seed', { state: 'finished' });
const dev = shell('dev');
const watch = shell('watch');
const listOf = (...list: Shell[]) => ({ list, lastMessage: 3 });
const heard = (...list: Shell[]) => heardShells(CLOSED_CARD, listOf(...list));

describe('the Background card', () => {
  test('is closed until the bar is pressed, which closes it again', () => {
    expect(heard(dev).open).toBe(false);
    const open = pressBar(heard(dev), [dev]);
    expect(open.open).toBe(true);
    expect(pressBar(open, [dev]).open).toBe(false);
  });

  test("opened from the bar, it is at the first shell the bar's words are of: a failed one, else a running one", () => {
    const port = shell('port', { state: 'failed' });
    expect(openShellOf(pressBar(CLOSED_CARD, [seed, dev, watch]), [seed, dev, watch])).toBe('dev');
    expect(openShellOf(pressBar(CLOSED_CARD, [seed, dev, port]), [seed, dev, port])).toBe('port');
  });

  test('a badge opens it at its shell, moves it there, and closes it when it is there already', () => {
    const atWatch = pressBadge(CLOSED_CARD, 'watch', [dev, watch]);
    expect(openShellOf(atWatch, [dev, watch])).toBe('watch');
    const atDev = pressBadge(atWatch, 'dev', [dev, watch]);
    expect(atDev.open).toBe(true);
    expect(openShellOf(atDev, [dev, watch])).toBe('dev');
    expect(pressBadge(atDev, 'dev', [dev, watch]).open).toBe(false);
  });

  test("an older shell's badge adds it until the card closes, whichever row is opened next", () => {
    const pressed = pressBadge(CLOSED_CARD, 'old', [old, dev]);
    expect(pressed.added).toEqual(['old']);
    expect(pressRow(pressed, 'dev', [old, dev]).added).toEqual(['old']);
    expect(closeCard(pressed).added).toBeUndefined();
  });

  test("an older shell stays when another badge is pressed, an older one's or not", () => {
    const older = shell('older', { state: 'failed', recent: false });
    const all = [older, old, dev];
    const listed = (card: ShellCardState) => cardShells(all, card.added).map(({ id }) => id);
    const both = pressBadge(pressBadge(CLOSED_CARD, 'old', all), 'dev', all);
    expect(listed(both)).toEqual(['old', 'dev']);
    expect(openShellOf(both, all)).toBe('dev');
    expect(listed(pressBadge(both, 'older', all))).toEqual(['older', 'old', 'dev']);
  });

  test('one shell shows its lines at a time, and none once its row is pressed again', () => {
    const open = pressBar(CLOSED_CARD, [dev, watch]);
    const next = pressRow(open, 'watch', [dev, watch]);
    expect(openShellOf(next, [dev, watch])).toBe('watch');
    expect(openShellOf(pressRow(next, 'watch', [dev, watch]), [dev, watch])).toBeUndefined();
  });

  test('moves on to one it still lists when the one it was at goes', () => {
    const atSeed = pressBadge(CLOSED_CARD, 'seed', [seed, dev]);
    expect(openShellOf(atSeed, [dev])).toBe('dev');
  });
});

describe('the card as the conversation goes on', () => {
  const at = (state: ShellCardState, lastMessage: number, ...list: Shell[]) => heardShells(state, { list, lastMessage });
  const open = pressBar(at(CLOSED_CARD, 3, dev), [dev]);
  const done = shell('dev', { state: 'finished' });

  test('stays when the bar goes, so the lines of a shell that just finished can be read', () => {
    expect(at(open, 3, done).open).toBe(true);
  });

  test('closes with the next message once no shell keeps the bar', () => {
    expect(at(at(open, 3, done), 5, shell('dev', { state: 'finished', recent: false })).open).toBe(false);
  });

  test('stays through a message while a shell runs', () => {
    expect(at(open, 5, dev).open).toBe(true);
  });

  test('closes when none of its shells is known any more, so it does not come up by itself with the next one', () => {
    const empty = at(open, 3);
    expect(empty.open).toBe(false);
    expect(at(empty, 3, watch).open).toBe(false);
  });

  test('is the same state when nothing about it changed', () => {
    expect(at(open, 3, dev)).toBe(open);
  });
});
