// The keys of a menu, on a right-click of two notes: a submenu, disabled rows, colours, and Delete last.
import { expect, type Locator } from '@playwright/test';
import { launch } from './agent-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';

test('the arrow keys and letters move through a menu once a press, and Enter right after one picks the row it went to, never the Delete it left', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  try {
    await window.evaluate(async () => {
      for (const [index, text] of ['First', 'Second'].entries()) {
        await globalThis.window.agentBoard.items.create({ kind: 'sticky', zoneId: null, x: 200 + index * 260, y: 200 + index * 60, width: 200, height: 160, rotation: 0, data: { text, color: '#ffef9f' } });
      }
    });
    const notes = window.getByTestId('sticky');
    await expect(notes).toHaveCount(2);
    await notes.first().click();
    await notes.last().click({ modifiers: ['Shift'] });
    await notes.last().click({ button: 'right' });
    const menu = window.getByRole('menu', { name: 'Selection' });
    const row = (name: string) => menu.getByRole('menuitem', { name: new RegExp(`^${name}`) });
    /** `key` goes to `to`, and is still there once any timer it set has fired. */
    const goes = async (key: string, to: Locator) => {
      await window.keyboard.press(key);
      await expect(to).toBeFocused();
      await window.waitForTimeout(50);
      await expect(to).toBeFocused();
    };

    /** Presses `keys` while the page is busy, so each is right behind the one before. */
    const atOnce = async (...keys: string[]) => {
      await window.evaluate(() => void setTimeout(() => {
        const until = performance.now() + 150;
        while (performance.now() < until);
      }));
      await Promise.all(keys.map((key) => window.keyboard.press(key)));
    };
    const corners = () => window.evaluate(async () => (await globalThis.window.agentBoard.items.list()).filter(({ kind }) => kind === 'sticky').map(({ x, y }) => [x, y]).sort(([a], [b]) => a! - b!));

    // From the card, which has the focus on a right-click, to the first row, and round both ends.
    await goes('ArrowDown', row('Ask Claude'));
    await goes('ArrowUp', row('Delete'));
    await goes('ArrowDown', row('Ask Claude'));
    await goes('End', row('Delete'));
    await goes('Home', row('Ask Claude'));

    // Typing goes to the row that starts so, and the arrows pass over a disabled one: Reset rotation, under Align.
    await window.keyboard.type('al');
    await expect(row('Align')).toBeFocused();
    await expect(row('Reset rotation')).toHaveAttribute('data-disabled', '');
    await window.keyboard.press('ArrowDown');
    await expect(row('Align')).not.toBeFocused();
    await expect(row('Reset rotation')).not.toBeFocused();
    await goes('ArrowUp', row('Align'));
    // As quickly too, from Align itself: the first letter goes to Ask Claude, and the second back. A second on, so they don't add to the "al" above.
    await window.waitForTimeout(1100);
    await atOnce('a', 'l');
    await window.waitForTimeout(50);
    await expect(row('Align')).toBeFocused();

    // The right arrow opens its submenu on the first row. Its last two are disabled, so up from there is the one over them.
    await window.keyboard.press('ArrowRight');
    const inside = window.getByRole('menu', { name: /^Align/ }).getByRole('menuitem');
    await expect(inside.filter({ hasText: 'Left edges' })).toBeFocused();
    await goes('ArrowUp', inside.filter({ hasText: 'Bottom edges' }));
    await goes('ArrowDown', inside.filter({ hasText: 'Left edges' }));
    await window.keyboard.press('ArrowLeft');
    await expect(inside).toHaveCount(0);
    await expect(row('Align')).toBeFocused();

    // Enter right behind an arrow, in the submenu: Bottom edges, under which both are as low, and not Left edges, where it was.
    await window.keyboard.press('ArrowRight');
    await expect(inside.filter({ hasText: 'Left edges' })).toBeFocused();
    await atOnce('ArrowUp', 'Enter');
    await expect(menu).toHaveCount(0);
    await expect.poll(corners).toEqual([[200, 260], [460, 260]]);

    // An arrow right behind a letter comes last, as they were pressed: not on Delete, where the letters go.
    await notes.last().click({ button: 'right' });
    await goes('ArrowDown', row('Ask Claude'));
    await atOnce('d', 'e', 'l', 'ArrowDown');
    await window.waitForTimeout(100);
    await expect(row('Delete')).not.toBeFocused();

    // And in the menu itself, from Delete round to the first row.
    await goes('End', row('Delete'));
    await atOnce('ArrowDown', 'Enter');
    const asked = window.getByRole('dialog', { name: 'Ask Claude' });
    await expect(asked).toBeVisible();
    await expect(notes).toHaveCount(2);

    // Nor does Enter right behind a letter pick the Delete it left.
    await window.keyboard.press('Escape');
    await expect(asked).toHaveCount(0);
    await notes.first().click();
    await notes.last().click({ modifiers: ['Shift'] });
    await notes.last().click({ button: 'right' });
    await goes('End', row('Delete'));
    await atOnce('a', 'Enter');
    await expect(asked).toBeVisible();
    await expect(notes).toHaveCount(2);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
