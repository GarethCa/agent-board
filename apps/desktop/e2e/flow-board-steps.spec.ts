// A flow board's steps sit where the user puts them: a dragged step is saved where it is left, with every other step
// where it was, and is there after the app opens again; undo puts it back. One added with no flow on the board is in none:
// drawn unwired, kept with those there before it. A step opens where it stands to be set up, and closes with Done.
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import { launch, SHELL_ENV, windowKey } from './agent-helpers.ts';
import { centreOf, drag, nodeRect, settledBox } from './board-helpers.ts';
import { removeDataDir, stopDaemon, tempDataDir, test } from './launch.ts';

/** Makes a flow board with a flow for each of `flows`, a rule to a Drop (by each of `answers` too), and opens it. */
const openFlowBoard = (window: Page, flows: string[], answers: string[] = []) =>
  window.evaluate(async ({ names, answers }) => {
    const { boards, intake } = globalThis.window.agentBoard;
    const board = await boards.create({ name: 'Intake', kind: 'flow' });
    for (const name of names) {
      await intake.save({
        boardId: board.id,
        name,
        graph: {
          sources: [],
          nodes: [
            { id: 'rule', kind: 'rule', name: `${name} rule`, config: { answers: answers.map((answer) => ({ answer, when: { field: 'title', test: 'exists' } })), otherwise: 'otherwise' }, next: Object.fromEntries([...answers, 'otherwise'].map((answer) => [answer, 'drop'])) },
            { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
          ],
        },
      });
    }
    await boards.open(board.id);
  }, { names: flows, answers });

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

test('a blank board starts a whole flow, its guide asks for each blank in turn, and undo takes both back', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await openFlowBoard(window, []);
    const sources = () =>
      window.evaluate(async () => {
        const { boards, intake } = globalThis.window.agentBoard;
        const board = (await boards.list()).find(({ kind }) => kind === 'flow')!;
        return (await intake.list(board.id)).flows.map((flow) => flow.graph.sources.map((source) => source.config));
      });
    await window.getByTestId('flow-board-blank').getByRole('button', { name: 'GitHub issues to agents' }).click();
    await expect(window.getByTestId('flow-board-lane')).toHaveCount(1);
    const guide = window.getByTestId('flow-guide');
    await expect(guide).toContainText('Blank 1 of 3');
    const repo = guide.getByLabel('Which repo?');
    await expect(repo).toBeFocused();
    await window.keyboard.type('acme/web');
    await window.keyboard.press('Enter');
    await expect(guide).toContainText('Blank 2 of 3');
    await expect(guide.getByLabel('What should the quick agent ask about each item?')).toBeFocused();
    expect(await sources()).toEqual([[{ repos: ['acme/web'] }]]);

    // Skipped, then back to the source to change its repo.
    await guide.getByRole('button', { name: 'Skip' }).click();
    await expect(guide).toHaveCount(0);
    await step(window, 'GitHub issues').first().click();
    await expect(repo).toHaveValue('acme/web');
    await guide.getByRole('button', { name: 'Done' }).click();
    await expect(guide).toHaveCount(0);

    await window.keyboard.press(windowKey('z'));
    await expect.poll(sources).toEqual([[{}]]);
    await window.keyboard.press(windowKey('z'));
    await expect.poll(sources).toEqual([[]]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('an answer with no line takes its next step from its + by keyboard, or joins one already there', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await window.evaluate(async () => {
      const { boards, intake } = globalThis.window.agentBoard;
      const board = await boards.create({ name: 'Intake', kind: 'flow' });
      const when = { field: 'title', op: 'contains', value: 'x' };
      await intake.save({
        boardId: board.id,
        name: 'Triage',
        graph: {
          sources: [],
          nodes: [
            { id: 'rule', kind: 'rule', name: 'Triage rule', config: { answers: [{ answer: 'bug', when }, { answer: 'idea', when }], otherwise: 'otherwise' }, next: { otherwise: 'drop' } },
            { id: 'drop', kind: 'outcome', name: 'Drop', outcome: 'drop', config: {} },
          ],
        },
      });
      await boards.open(board.id);
    });
    /** Where the saved rule sends each answer. */
    const next = () =>
      window.evaluate(async () => {
        const { boards, intake } = globalThis.window.agentBoard;
        const board = (await boards.list()).find(({ kind }) => kind === 'flow')!;
        const graph = (await intake.list(board.id)).flows[0]!.graph;
        return { next: (graph.nodes.find((node) => node.id === 'rule') as { next: Record<string, string> }).next, kinds: graph.nodes.map((node) => ('outcome' in node ? node.outcome : node.kind)) };
      });
    const flowBoard = window.getByTestId('flow-board');

    // The + is a button reached by keyboard: Enter opens what can come next, the likely step first.
    const bug = flowBoard.getByRole('button', { name: 'bug: add the next step' });
    await bug.focus();
    await window.keyboard.press('Enter');
    const menu = window.getByRole('menu', { name: 'bug: what next?' });
    await expect(menu.getByRole('menuitem').first()).toHaveText(/^Queue/);
    await menu.getByRole('menuitem', { name: /^Queue/ }).click();
    await expect.poll(async () => (await next()).kinds).toContain('queue');
    const { next: afterAdd } = await next();
    expect(afterAdd.bug).toBeDefined();
    await expect(flowBoard.getByRole('button', { name: 'bug: add the next step' })).toHaveCount(0);
    // A pick in the menu isn't a click on its step: the step stays closed.
    await expect(window.getByTestId('flow-sheet')).toHaveCount(0);

    // Join, then Esc: nothing is joined.
    await flowBoard.getByRole('button', { name: 'idea: add the next step' }).click();
    await window.getByRole('menuitem', { name: 'or join to a step already here' }).click();
    await expect(window.getByText('Pick the step this line goes to')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.getByText('Pick the step this line goes to')).toHaveCount(0);
    expect((await next()).next.idea).toBeUndefined();

    // Join again and press Enter on Drop: the line goes there.
    await flowBoard.getByRole('button', { name: 'idea: add the next step' }).click();
    await window.getByRole('menuitem', { name: 'or join to a step already here' }).click();
    await flowBoard.getByRole('button', { name: 'Join the line to Drop' }).focus();
    await window.keyboard.press('Enter');
    await expect.poll(async () => (await next()).next.idea).toBe('drop');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a step opens where it stands, closes with Done, and comes back closed when its Delete is undone', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await openFlowBoard(window, ['Issues', 'Support'], ['bug']);
    await expect(step(window, 'Support rule')).toBeVisible();
    const sheet = window.getByTestId('flow-sheet');
    const rule = () =>
      window.evaluate(async () => {
        const { boards, intake } = globalThis.window.agentBoard;
        const board = (await boards.list()).find(({ kind }) => kind === 'flow')!;
        const graph = (await intake.list(board.id)).flows.find((flow) => flow.name === 'Issues')!.graph;
        return graph.nodes.find((node) => node.id === 'rule') as { config: { answers: { when: unknown }[] }; next: Record<string, string> } | undefined;
      });
    const overlap = async () => {
      const [a, b] = [await nodeRect(step(window, 'Issues rule')), await nodeRect(step(window, 'Support rule'))];
      return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    };

    // Opened, it covers no other step; a click inside it, on Done, closes it and opens nothing again.
    await settledBox(step(window, 'Issues rule'));
    await step(window, 'Issues rule').click();
    await expect(sheet).toBeVisible();
    expect(await overlap()).toBe(false);
    await sheet.getByRole('button', { name: 'Done' }).click();
    await expect(sheet).toHaveCount(0);

    // What is picked in each of its menus is saved: how its tests join, what a test asks, and where an answer goes.
    await step(window, 'Issues rule').click();
    await sheet.getByLabel('All or any', { exact: true }).selectOption('any');
    await expect.poll(async () => (await rule())?.config.answers[0]!.when).toEqual({ any: [{ field: 'title', test: 'exists' }] });
    await sheet.getByLabel('Test', { exact: true }).selectOption('not exists');
    await expect.poll(async () => (await rule())?.config.answers[0]!.when).toEqual({ any: [{ field: 'title', test: 'exists', not: true }] });
    await sheet.getByLabel('Where bug goes').selectOption({ label: 'Your OK, until joined' });
    await expect.poll(async () => (await rule())?.next).toEqual({ otherwise: 'drop' });
    await expect(sheet).toBeVisible();
    // Its last line can't be taken away too: a step needs one.
    await expect(sheet.getByLabel('Where otherwise goes').getByRole('option', { name: 'Your OK, until joined' })).toHaveCount(0);

    // Delete takes the step away; Undo brings it back, closed.
    await sheet.getByRole('button', { name: 'Delete' }).click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(rule).toBeUndefined();
    await window.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await rule()) !== undefined).toBe(true);
    await expect(step(window, 'Issues rule')).toBeVisible();
    await expect(sheet).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a step left with nowhere to go says so on itself, and each of its buttons fixes it in one press', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    await openFlowBoard(window, ['Issues']);
    const flowBoard = window.getByTestId('flow-board');
    const problem = step(window, 'Issues rule').getByTestId('flow-board-step-problem');
    const chip = flowBoard.getByTestId('flow-board-lane').getByText('1 thing to fix');
    /** What the saved rule's one line goes to. */
    const goesTo = () =>
      window.evaluate(async () => {
        const { boards, intake } = globalThis.window.agentBoard;
        const board = (await boards.list()).find(({ kind }) => kind === 'flow')!;
        const { nodes } = (await intake.list(board.id)).flows[0]!.graph;
        const { next } = nodes.find((node) => node.id === 'rule') as { next: Record<string, string> };
        const to = nodes.find((node) => node.id === next.otherwise);
        return to !== undefined && 'outcome' in to ? to.outcome : undefined;
      });
    const deleteDrop = async () => {
      await settledBox(step(window, 'Drop'));
      await step(window, 'Drop').click();
      await window.keyboard.press('Delete');
      await expect(problem).toContainText('“otherwise” has nowhere to go from here');
      await expect(chip).toBeVisible();
      expect(await goesTo()).toBe('drop');
    };

    await deleteDrop();
    await problem.getByRole('button', { name: 'Pick another step' }).click();
    await window.getByRole('menu', { name: 'otherwise: what next?' }).getByRole('menuitem', { name: /^Queue/ }).click();
    await expect.poll(goesTo).toBe('queue');
    await expect(problem).toHaveCount(0);
    await expect(chip).toHaveCount(0);

    await clickEdit(app, 'Undo');
    await expect.poll(goesTo).toBe('drop');
    await deleteDrop();
    await problem.getByRole('button', { name: 'Join to Your OK' }).click();
    await expect.poll(goesTo).toBe('hold');
    await expect(problem).toHaveCount(0);
    await expect(chip).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
