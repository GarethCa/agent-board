// A flow board's steps sit where the user puts them: a dragged step is saved where it is left, with every other step
// where it was, and is there after the app opens again; undo puts it back. One added with no flow on the board is in none:
// drawn unwired, kept with those there before it.
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { launch, SHELL_ENV, windowKey } from './agent-helpers.ts';
import { centreOf, drag, nodeRect, settledBox } from './board-helpers.ts';
import { removeDataDir, stopDaemon, tempDataDir, test } from './launch.ts';

/** Makes a flow board with a flow for each of `flows`, a rule to a Drop, and opens it. */
const openFlowBoard = (window: Page, flows: string[]) =>
  window.evaluate(async (names) => {
    const { boards, intake } = globalThis.window.agentBoard;
    const board = await boards.create({ name: 'Intake', kind: 'flow' });
    for (const name of names) {
      await intake.save({
        boardId: board.id,
        name,
        graph: {
          sources: [],
          nodes: [
            { id: 'rule', kind: 'rule', name: `${name} rule`, config: { answers: [], otherwise: 'otherwise' }, next: { otherwise: 'drop' } },
            { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
          ],
        },
      });
    }
    await boards.open(board.id);
  }, flows);

/** The React Flow node of the step shown as `text`. */
const step = (window: Page, text: string) => window.getByTestId('flow-board').locator('.react-flow__node-step').filter({ hasText: text });

const placeOf = async (window: Page, text: string) => {
  const { x, y } = await nodeRect(step(window, text));
  return { x: Math.round(x), y: Math.round(y) };
};

/** Where the daemon keeps the rule of the flow called `name`: null until it is dragged. The window's undo has the move by then too. */
const savedPlace = (window: Page, name: string) =>
  window.evaluate(async (flowName) => {
    const { boards, intake } = globalThis.window.agentBoard;
    const board = (await boards.list()).find(({ kind }) => kind === 'flow')!;
    return (await intake.list(board.id)).flows.find((flow) => flow.name === flowName)?.places.rule ?? null;
  }, name);

/** Picks `label` in the Edit menu with a click, as no key was pressed. */
const clickEdit = (app: ElectronApplication, label: string) =>
  app.evaluate(({ Menu }, label) => {
    const edit = Menu.getApplicationMenu()!.items.find((item) => item.label === 'Edit');
    edit!.submenu!.items.find((item) => item.label === label)!.click();
  }, label);

test('a dragged step stays where it is left, moves no other, and goes back on undo', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await openFlowBoard(window, ['Issues', 'Support']);
    await expect(step(window, 'Support rule')).toBeVisible();
    const from = centreOf(await settledBox(step(window, 'Issues rule')));
    const before = await placeOf(window, 'Issues rule');
    const other = await placeOf(window, 'Support rule');

    // Held mid-drag: both flows' lines are still drawn, and the dragged step's follows it.
    const lines = window.getByTestId('flow-board').locator('.react-flow__edge');
    const paths = () => lines.evaluateAll((each) => each.map((line) => line.querySelector('path')?.getAttribute('d')));
    await expect(lines).toHaveCount(2);
    const still = await paths();
    await window.mouse.move(from.x, from.y);
    await window.mouse.down();
    await window.mouse.move(from.x + 60, from.y + 140, { steps: 12 });
    await expect.poll(async () => (await paths()).filter((path, index) => path !== still[index]).length).toBe(1);
    await expect(lines).toHaveCount(2);
    await window.mouse.up();
    await expect.poll(() => savedPlace(window, 'Issues')).not.toBeNull();
    const left = await placeOf(window, 'Issues rule');
    expect(left.y).toBeGreaterThan(before.y);
    expect(await placeOf(window, 'Support rule')).toEqual(other);

    await app.close();
    await stopDaemon(dataDir);
    ({ app, window } = await launch(dataDir, SHELL_ENV));
    await expect(step(window, 'Issues rule')).toBeVisible();
    expect(await placeOf(window, 'Issues rule')).toEqual(left);
    expect(await placeOf(window, 'Support rule')).toEqual(other);

    // A new window has nothing to undo: it takes back its own move, to where the last one left it.
    const again = centreOf(await settledBox(step(window, 'Issues rule')));
    const saved = await savedPlace(window, 'Issues');
    await drag(window, again, { x: again.x + 80, y: again.y });
    await expect.poll(() => savedPlace(window, 'Issues')).not.toEqual(saved);
    expect(await placeOf(window, 'Issues rule')).not.toEqual(left);
    await window.keyboard.press(windowKey('z'));
    await expect.poll(() => placeOf(window, 'Issues rule')).toEqual(left);

    // Edit › Redo and Undo, clicked, step the board's history as the keys do.
    await clickEdit(app, 'Redo');
    await expect.poll(() => placeOf(window, 'Issues rule')).not.toEqual(left);
    await clickEdit(app, 'Undo');
    await expect.poll(() => placeOf(window, 'Issues rule')).toEqual(left);
    await expect.poll(() => savedPlace(window, 'Issues')).toEqual(saved);

    // With Hand, a drag that starts on a step pans the board and moves no step; with Select again, it moves the step.
    const view = () => window.getByTestId('flow-board').locator('.react-flow__viewport').evaluate((each) => (each as HTMLElement).style.transform);
    const unpanned = await view();
    await window.keyboard.press('h');
    const held = centreOf(await settledBox(step(window, 'Issues rule')));
    await drag(window, held, { x: held.x + 80, y: held.y + 40 });
    await expect.poll(view).not.toBe(unpanned);
    expect(await placeOf(window, 'Issues rule')).toEqual(left);
    expect(await savedPlace(window, 'Issues')).toEqual(saved);
    await window.keyboard.press('v');
    const selected = centreOf(await settledBox(step(window, 'Issues rule')));
    await drag(window, selected, { x: selected.x + 80, y: selected.y });
    await expect.poll(() => savedPlace(window, 'Issues')).not.toEqual(saved);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('steps add with no flow on the board, unwired, and are there after it opens again', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await openFlowBoard(window, []);
    const unwired = (page: Page) => page.getByTestId('flow-board').locator('[data-testid="flow-board-step"][data-unwired]');
    const tools = window.getByTestId('flow-board-tools');
    await tools.getByRole('button', { name: 'Router', exact: true }).click();
    await tools.getByRole('button', { name: 'Limit', exact: true }).click();
    await expect(unwired(window)).toHaveCount(2);
    await expect(window.getByTestId('flow-board-lane')).toHaveCount(0);

    await app.close();
    await stopDaemon(dataDir);
    ({ app, window } = await launch(dataDir, SHELL_ENV));
    await expect(unwired(window)).toHaveCount(2);
    await window.getByTestId('flow-board-tools').getByRole('button', { name: 'Router', exact: true }).click();
    await expect(unwired(window)).toHaveCount(3);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
