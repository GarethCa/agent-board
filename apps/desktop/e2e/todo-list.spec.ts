import { expect, type Page } from '@playwright/test';
import type { TodoData } from '@agent-board/daemon/protocol';
import { rmSync } from 'node:fs';
import { launch, sessionWindow, spawnAgent } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

// A to-do list on the board: an agent's `remind` (the fake claude's `Remind: …`) puts one under its tile, its zone's tab
// counts what is left, and the user ticks, adds and folds it in place, each saved as the user's. Folded, one click on
// its pill opens a peek of it, and ⤢ there or a double-click on the pill opens it full screen.

const card = (window: Page) => window.getByTestId('todo-card');
const badge = (window: Page) => window.getByTestId('zone-todo-badge');

/** The saved lines of the board's one to-do list. */
const savedLines = (page: Page) =>
  page.evaluate(async () => {
    const items = await window.agentBoard.items.list();
    return (items.find((item) => item.kind === 'todo')!.data as unknown as TodoData).lines;
  });

test("an agent's reminders make its to-do list, counted on the zone's tab, which the user ticks, adds to and folds", async () => {
  const setup = scratch('ask-plan');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, setup.env);
  try {
    await pickFolderNext(app, setup.repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Remind: Send #214 off for approval ;; Restart the app');

    // Its list, with who wrote each line, and the count of what is left on the zone's tab.
    await expect(card(window)).toBeVisible();
    await expect(card(window).getByTestId('todo-line')).toHaveCount(2);
    await expect(card(window).getByTestId('todo-count')).toHaveText('2');
    await expect(badge(window)).toHaveText('2');

    // The user ticks one: the count goes down, and the tick is saved as theirs.
    await card(window).getByRole('checkbox', { name: 'Send #214 off for approval' }).click();
    await expect(card(window).getByTestId('todo-count')).toHaveText('1');
    await expect(badge(window)).toHaveText('1');
    await expect.poll(async () => (await savedLines(window))[0]?.done?.by.kind).toBe('user');

    // The tab's count lists the zone's lists by whose they are; a tick there is the card's, and stays to be unticked.
    await badge(window).click();
    const popover = window.getByTestId('zone-todo-popover');
    await expect(popover.getByTestId('zone-todo-group')).toHaveCount(1);
    await expect(popover.getByTestId('todo-pop-line')).toHaveCount(2);
    await popover.getByRole('checkbox', { name: 'Restart the app' }).click();
    await expect(card(window).getByTestId('todo-count')).toHaveText('All done');
    await popover.getByRole('checkbox', { name: 'Restart the app' }).click();
    await expect(badge(window)).toHaveText('1');

    // A double-click edits a line there: esc cancels the edit and leaves the list open, ↵ saves it trimmed, and an
    // emptied line keeps its words.
    const text = (name: string) => popover.getByTestId('todo-pop-line').locator('.todo-text', { hasText: name });
    const lineField = popover.getByTestId('todo-input');
    await text('Restart the app').dblclick();
    await lineField.fill('Half typed');
    await lineField.press('Escape');
    await expect(popover).toBeVisible();
    await expect(lineField).toHaveCount(0);
    await expect(text('Restart the app')).toBeVisible();
    await text('Restart the app').dblclick();
    await lineField.fill('  Restart the app tonight  ');
    await lineField.press('Enter');
    await expect(text('Restart the app tonight')).toBeVisible();
    await expect.poll(async () => (await savedLines(window))[1]?.text).toBe('Restart the app tonight');
    await text('Restart the app tonight').dblclick();
    await lineField.fill('');
    await lineField.press('Enter');
    await expect(text('Restart the app tonight')).toBeVisible();

    await window.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);

    // The agent's list opens as a tab in its window, the same list.
    await card(window).locator('.todo-head').click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Open in its window' }).click();
    const tab = sessionWindow(window).getByTestId('todo-tab');
    await expect(tab.getByTestId('todo-line')).toHaveCount(2);
    await tab.getByRole('checkbox', { name: 'Restart the app' }).click();
    await expect(badge(window)).toHaveCount(0);
    await tab.getByRole('checkbox', { name: 'Restart the app' }).click();
    await expect(badge(window)).toHaveText('1');
    await sessionWindow(window).getByRole('button', { name: 'Close session window' }).click();
    await expect(sessionWindow(window)).toHaveCount(0);

    // And adds one of their own, from the foot.
    await card(window).getByRole('button', { name: 'Add a to-do' }).click();
    const field = card(window).getByTestId('todo-input');
    await expect(field).toBeFocused();
    await field.fill('Book the release slot');
    await field.press('Enter');
    await field.press('Escape');
    await expect(card(window).getByTestId('todo-line')).toHaveCount(3);
    await expect(badge(window)).toHaveText('2');
    await expect.poll(async () => (await savedLines(window)).map((line) => line.by.kind)).toEqual(['agent', 'agent', 'user']);

    // A double-click on the card's head opens it full screen, and so does ⌘↵ on the selected list; esc goes back.
    const todoFull = window.getByTestId('todo-full');
    await card(window).locator('.todo-head').dblclick();
    await expect(todoFull).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(todoFull).toHaveCount(0);
    await window.keyboard.press('Meta+Enter');
    await expect(todoFull).toBeVisible();
    // An arrow there does nothing to the list itself, selected on the board behind.
    const listPlace = () =>
      window.evaluate(async () => {
        const { x, y } = (await globalThis.window.agentBoard.items.list()).find(({ kind }) => kind === 'todo')!;
        return { x, y };
      });
    const before = await listPlace();
    await window.keyboard.press('ArrowRight');
    await todoFull.getByRole('button', { name: 'Add a to-do' }).first().focus();
    await window.keyboard.press('ArrowRight');
    // Longer than the pause before a nudged card's place is saved.
    await window.waitForTimeout(600);
    expect(await listPlace()).toEqual(before);
    await window.keyboard.press('Escape');
    await expect(todoFull).toHaveCount(0);

    // Ticked off, the tab's count goes, and the folded pill says all done.
    for (const name of ['Restart the app', 'Book the release slot']) await card(window).getByRole('checkbox', { name }).click();
    await expect(badge(window)).toHaveCount(0);
    await card(window).locator('.todo-head').click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Fold' }).click();
    await expect(window.getByTestId('todo-pill')).toHaveText(/All done/);

    // One click on the pill opens its peek, which adds a line of the user's.
    const face = window.getByTestId('todo-pill').getByRole('button', { name: /open its peek/ });
    await face.click();
    const peek = window.getByTestId('todo-peek');
    await expect(peek).toBeVisible();
    await peek.getByPlaceholder('Add a to-do').fill('Write the notes');
    await peek.getByPlaceholder('Add a to-do').press('Enter');
    await expect(peek.getByTestId('todo-pop-line')).toHaveCount(4);
    await expect(badge(window)).toHaveText('1');

    // ⤢ opens it full screen: what is left, then what is ticked; Space ticks the picked line, esc goes back.
    await peek.getByRole('button', { name: 'Open full screen' }).click();
    const full = todoFull;
    await expect(full).toBeVisible();
    await expect(peek).toHaveCount(0);
    const rows = full.getByRole('list', { name: 'To-dos in groups' }).locator('.todo-full-item');
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toHaveText(/Write the notes/);
    await expect(rows.first()).toBeFocused();
    await window.keyboard.press(' ');
    await expect(badge(window)).toHaveCount(0);
    await expect.poll(async () => (await savedLines(window))[3]?.done?.by.kind).toBe('user');
    await window.keyboard.press('Escape');
    await expect(full).toHaveCount(0);

    // A double-click on the pill opens it full screen too. Show an agent's line on the board: the full screen goes, so
    // the board shows it.
    await face.dblclick();
    await expect(full).toBeVisible();
    await full.getByRole('button', { name: /^Send #214 off for approval/ }).click();
    await full.getByRole('button', { name: /^Show .+ on the board$/ }).click();
    await expect(full).toHaveCount(0);

    // V switches it to the board; a card dragged into Done is ticked, and the list opens on the board again.
    await face.dblclick();
    await window.keyboard.press('v');
    const lanes = full.locator('.todo-board');
    await expect(lanes).toBeVisible();
    // ⌫ off a card, on the view switch, deletes nothing: not a card, and not the list behind the full screen.
    await full.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Board' }).focus();
    await window.keyboard.press('Backspace');
    await expect(full.locator('.todo-board-card')).toHaveCount(4);
    // Every line is ticked by now (a card is matched by its name, as its writer mark is the agent, named for both lines): a card dragged out of Done is unticked, and dragged back in is ticked again.
    const sent = (lane: string) => full.locator(`section[data-lane="${lane}"]`).getByRole('listitem', { name: 'Send #214 off for approval', exact: true });
    await sent('done').dragTo(full.locator('section[data-lane="todo"]'));
    await expect.poll(async () => (await savedLines(window)).find((line) => line.text === 'Send #214 off for approval')?.done).toBeNull();
    await sent('todo').dragTo(full.locator('section[data-lane="done"]'));
    await expect.poll(async () => (await savedLines(window)).find((line) => line.text === 'Send #214 off for approval')?.done?.by.kind).toBe('user');
    await expect(sent('done')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(full).toHaveCount(0);
    await face.dblclick();
    await expect(lanes).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(setup.dir, { recursive: true, force: true });
  }
});
