import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { CommandShell, Shell } from './shells';
import { cardPlace, keepCard, nextTray, trayOf, useShellTray, type CardSidebar, type Tray, type TrayStep } from './use-shell-tray';

const shell = (id: string, over: Partial<CommandShell> = {}): Shell => ({ kind: 'shell', id, toolUseId: id, command: `pnpm ${id}`, state: 'running', inChat: true, recent: true, rerun: false, ...over });
const dev = shell('dev');
const watch = shell('watch');
const told: TrayStep = { kind: 'heard', told: { list: [dev, watch], lastMessage: 3 } };
const after = (tray: Tray, ...steps: TrayStep[]) => steps.reduce(nextTray, tray);

describe("a session view's shells", () => {
  test('are none, and the card closed, until its chat has told of them', () => {
    const tray = trayOf('fresh');
    expect(tray.shells).toEqual([]);
    expect(tray.card.open).toBe(false);
    expect(after(tray, told).shells).toEqual([dev, watch]);
  });

  test("an open card is open again when the session is next shown, a closed one isn't, and no other session's is", () => {
    const open = after(trayOf('one'), told, { kind: 'badge', id: 'watch' });
    keepCard('one', open.card);
    expect(after(trayOf('one'), told).card).toEqual(open.card);
    expect(trayOf('other').card.open).toBe(false);
    keepCard('one', after(open, { kind: 'close' }).card);
    expect(trayOf('one').card.open).toBe(false);
  });

  test('shows a command as often as it is asked, and no more once the chat has shown it', () => {
    const first = after(trayOf('show'), told, { kind: 'show', id: 'dev' });
    const second = after(first, { kind: 'show', id: 'dev' });
    expect(first.show?.callId).toBe('dev');
    expect(second.show).not.toBe(first.show);
    expect(after(second, { kind: 'shown' }).show).toBeUndefined();
  });

  test('is the same state when it hears the same again', () => {
    const tray = after(trayOf('same'), told);
    expect(after(tray, told)).toBe(tray);
  });

  test("an open card the user can't see, on a shelf turned away from, is shown again by a press of the bar or of its badge", () => {
    const open = after(trayOf('unseen'), told, { kind: 'badge', id: 'watch' });
    expect(after(open, { kind: 'bar', unseen: true }).card).toEqual(open.card);
    expect(after(open, { kind: 'badge', id: 'watch', unseen: true }).card).toEqual(open.card);
    expect(after(open, { kind: 'badge', id: 'dev', unseen: true }).card).toMatchObject({ open: true, at: 'dev' });
    expect(after(open, { kind: 'bar' }).card.open).toBe(false);
    expect(after(open, { kind: 'badge', id: 'watch' }).card.open).toBe(false);
  });

  test('a closed card opens from either, whatever shelf is on', () => {
    const closed = after(trayOf('closed'), told);
    expect(after(closed, { kind: 'bar', unseen: true }).card.open).toBe(true);
    expect(after(closed, { kind: 'badge', id: 'dev', unseen: true }).card).toMatchObject({ open: true, at: 'dev' });
  });
});

describe('where the Background card is', () => {
  test("in the sidebar's Now while one is open beside the chat, unseen while another shelf is on", () => {
    expect(cardPlace({ beside: true, shelf: 'page' })).toBe('now');
    expect(cardPlace({ beside: true, shelf: 'made' })).toBe('other-shelf');
  });

  test('above the bar with no sidebar, or one collapsed, whichever shelf it was on', () => {
    expect(cardPlace(undefined)).toBe('above-bar');
    expect(cardPlace({ beside: false, shelf: 'page' })).toBe('above-bar');
    expect(cardPlace({ beside: false, shelf: 'made' })).toBe('above-bar');
  });
});

describe('the shelf the sidebar is on', () => {
  /** The shelves a press of the bar or of the shell's badge turns the sidebar to, with the card open at it or closed. */
  const turnedTo = (press: 'bar' | 'badge', { open, ...sidebar }: { open: boolean } & Pick<CardSidebar, 'beside' | 'shelf'>) => {
    const turned: string[] = [];
    const card = after(trayOf('fresh'), told, { kind: 'badge', id: 'dev' }).card;
    keepCard('shelf', open ? card : { ...card, open: false });
    let view!: ReturnType<typeof useShellTray>;
    const View = () => {
      view = useShellTray('shelf', { ...sidebar, onShelf: (shelf) => turned.push(shelf) });
      return null;
    };
    renderToStaticMarkup(createElement(View));
    if (press === 'bar') view.tray.onBar();
    else view.chat.onBadge('dev');
    return turned;
  };

  test('turns to Now with a press that opens the card, or shows one out of sight', () => {
    for (const press of ['bar', 'badge'] as const) {
      expect(turnedTo(press, { open: false, beside: true, shelf: 'made' })).toEqual(['page']);
      expect(turnedTo(press, { open: false, beside: false, shelf: 'made' })).toEqual(['page']);
      expect(turnedTo(press, { open: true, beside: true, shelf: 'made' })).toEqual(['page']);
    }
  });

  test('stays the one picked with a press that closes the card over the bar', () => {
    expect(turnedTo('bar', { open: true, beside: false, shelf: 'made' })).toEqual([]);
  });
});
