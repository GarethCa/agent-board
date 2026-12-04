// Move to board: a zone's ⋯ and a note's context menu send them to another board, a note dragged onto a board's row in
// the open board menu goes there too, and the toast undoes each. A zone takes what is in it, its shell still running;
// a line to something staying behind is named in a confirmation, removed, and back on Undo.
import { expect, type Page } from '@playwright/test';
import type { Board, BoardItem, Connector, Shell } from '@agent-board/daemon/protocol';
import { centreOf, drag, withDaemon } from './board-helpers.ts';
import { launch, openSubmenu, SHELL_ENV, zoneNamed } from './agent-helpers.ts';
import { test, removeDataDir, stopDaemon, tempDataDir } from './launch.ts';

const boardButton = (window: Page, name: string) => window.getByTestId('board-menu').getByRole('button', { name: `Board: ${name}` });
const note = (window: Page, id: string) => window.locator(`.react-flow__node[data-id="item:${id}"]`);
const toast = (window: Page) => window.getByRole('list', { name: 'Notifications' }).getByRole('listitem').last();

const sticky = (text: string, x: number, y: number) => ({ kind: 'sticky' as const, zoneId: null, x, y, width: 160, height: 160, data: { text, color: '#fff3a3' } });

test('moves a zone with its running shell, a note with a line to one staying, and a note dropped on a board row, and undoes each', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await expect(boardButton(window, 'My board')).toBeVisible();
    const seeded = await withDaemon(dataDir, async (client) => {
      const [mine] = (await client.call('boards.list')) as Board[];
      const side = await client.call('boards.create', { name: 'Side' });
      const zone = await client.call('zone.addUnbound', { name: 'Web', x: 80, y: 120, width: 560, height: 420, boardId: mine!.id });
      const shell = await client.call('shell.create', { zoneId: zone.id });
      const a = (await client.call('item.create', sticky('A', 720, 200))) as BoardItem;
      const b = (await client.call('item.create', sticky('B', 960, 200))) as BoardItem;
      await client.call('connector.create', { from: { type: 'item', id: a.id, side: 'right' }, to: { type: 'item', id: b.id, side: 'left' } });
      return { mine: mine!, side, shell, a, b };
    });
    const shells = () => withDaemon(dataDir, (client) => client.call('shell.list')) as Promise<Shell[]>;
    const connectors = () => withDaemon(dataDir, (client) => client.call('connector.list')) as Promise<Connector[]>;
    const web = zoneNamed(window, 'Web');
    await expect(web).toBeVisible();

    // The zone's ⋯ ▸ Move to board lists the other board, then New board…; nothing goes along and no line is cut, so it
    // moves at once, its shell with it, still running in the same session.
    await web.getByRole('button', { name: 'Zone options' }).click();
    const boards = await openSubmenu(window, 'Move to board');
    await expect(boards.getByRole('menuitem')).toHaveText([/Side/, /New board/]);
    await boards.getByRole('menuitem', { name: /Side/ }).click();
    await expect(toast(window)).toContainText(/Moved \d+ to Side/);
    await expect(web).toHaveCount(0);
    await expect
      .poll(async () => (await shells()).map((shell) => [shell.id, shell.boardId, shell.layout, shell.endedPanes.length]))
      .toEqual([[seeded.shell.id, seeded.side.id, seeded.shell.layout, 0]]);
    await window.screenshot({ path: test.info().outputPath('zone-moved-toast.png') });

    // Undo puts it back where it was.
    await toast(window).getByRole('button', { name: 'Undo' }).click();
    await expect(web).toBeVisible();
    await expect.poll(async () => (await shells())[0]?.boardId).toBe(seeded.mine.id);

    // A note joined to one staying asks first, saying the line goes; Undo brings the line back.
    // Pointed at, as a user does, its submenu opens wholly inside the window.
    await note(window, seeded.a.id).click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Move to board/ }).hover();
    const sideFromNote = window.getByRole('menu', { name: /^Move to board/ }).getByRole('menuitem', { name: /Side/ });
    await expect(sideFromNote).toBeVisible();
    await window.screenshot({ path: test.info().outputPath('note-submenu.png') });
    const room = await window.evaluate(() => ({ width: globalThis.innerWidth, height: globalThis.innerHeight }));
    const box = (await sideFromNote.boundingBox())!;
    expect({ left: box.x >= 0, top: box.y >= 0, right: box.x + box.width <= room.width, bottom: box.y + box.height <= room.height }).toEqual({ left: true, top: true, right: true, bottom: true });
    // Then it goes there as a hand does, in steps: Radix keeps a submenu open only for a pointer it has seen heading its way.
    const centre = centreOf(box);
    await window.mouse.move(centre.x, centre.y, { steps: 8 });
    await sideFromNote.click();
    const confirm = window.getByRole('alertdialog', { name: 'Move "sticky note" to Side?' });
    await expect(confirm).toContainText('One connection to a tile staying here will be removed.');
    await window.screenshot({ path: test.info().outputPath('confirm.png') });
    await confirm.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(note(window, seeded.a.id)).toHaveCount(0);
    await expect.poll(async () => (await connectors()).length).toBe(0);
    await toast(window).getByRole('button', { name: 'Undo' }).click();
    await expect(note(window, seeded.a.id)).toBeVisible();
    await expect.poll(async () => (await connectors()).length).toBe(1);

    // Dragged onto Side's row in the open board menu, B goes to Side, and Go there shows it.
    await boardButton(window, 'My board').click();
    const sideRow = window.getByTestId('board-row').filter({ hasText: 'Side' });
    await expect(sideRow).toBeVisible();
    await drag(window, centreOf((await note(window, seeded.b.id).boundingBox())!), centreOf((await sideRow.boundingBox())!));
    const asked = window.getByRole('alertdialog');
    await asked.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(note(window, seeded.b.id)).toHaveCount(0);
    await toast(window).getByRole('button', { name: 'Go there' }).click();
    await expect(boardButton(window, 'Side')).toBeVisible();
    await expect(note(window, seeded.b.id)).toBeVisible();
  } finally {
    await app.close();
    await stopDaemon(dataDir);
    removeDataDir(dataDir);
  }
});
