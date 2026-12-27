// What a flow made links back to it: the zone it lands in says so and opens the flow board on the step that sends work
// there, and a job it queued and the tile of an agent it started each open the board on their trail. Deleting the flow
// board drops the links at once, undoing that brings them back, and deleting the flow leaves the job and the agent, with
// nothing on the board naming the flow.
import { createTempKeychain } from '@agent-board/tracker/testing';
import { expect } from '@playwright/test';
import { launch, tile } from './agent-helpers.ts';
import { settledBox, withDaemon } from './board-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

test('a zone, a queued job and an agent open the flow board on the flow behind them, and lose their links when it is deleted', async () => {
  // A webhook source's secret goes to a throwaway keychain file, which only macOS has.
  test.skip(process.platform !== 'darwin', 'needs a throwaway macOS keychain');
  const keychain = createTempKeychain();
  const dataDir = tempDataDir();
  const { repo, env } = scratch('output');
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_KEYCHAIN: keychain.path });
  try {
    const zone = await withDaemon(dataDir, (client) => client.call('zone.add', { path: repo, name: 'Support', x: 0, y: 0, width: 1100, height: 620 }));
    const made = await window.evaluate(async (zoneId) => {
      const { boards, intake, items } = globalThis.window.agentBoard;
      const home = (await boards.list()).find(({ kind }) => kind !== 'flow')!;
      const data = { title: 'Questions', madeBy: { kind: 'user' as const }, audience: 'agents' as const, noAgents: false, count: 0 };
      await items.create({ kind: 'queue', zoneId, x: 40, y: 80, width: 340, height: 244, data });
      const board = await boards.create({ name: 'Intake', kind: 'flow' });
      const flow = await intake.save({
        boardId: board.id,
        name: 'Inbox',
        graph: {
          sources: [{ id: 'hook', kind: 'webhook', name: 'Webhook', next: 'kind', config: {} }],
          nodes: [
            {
              id: 'kind',
              kind: 'rule',
              name: 'Kind',
              config: { answers: [{ answer: 'question', when: { field: 'title', test: 'endsWith', value: '?' } }], otherwise: 'bug' },
              next: { question: 'questions', bug: 'huddle' },
            },
            { id: 'questions', kind: 'outcome', name: 'Ask support', outcome: 'queue', config: { zoneId, queue: 'Questions' } },
            { id: 'huddle', kind: 'outcome', name: 'Fix it', outcome: 'huddle', config: { zoneId } },
          ],
        },
      });
      const { url } = await intake.webhook(flow.id, 'hook');
      return { home: home.id, board: board.id, flow: flow.id, url, secret: (await intake.webhookSecret(flow.id, 'hook')).secret };
    }, zone.id);
    const flowBoard = window.getByTestId('flow-board');
    // Fitted into view: at the board's own origin, the zone's bar is under the strip along the window's top that drags it.
    const goHome = async () => {
      await window.evaluate((id) => globalThis.window.agentBoard.boards.open(id), made.home);
      await expect(flowBoard).toHaveCount(0);
      await window.getByRole('button', { name: 'Fit View' }).click();
      await settledBox(window.locator('.react-flow__node-zone'));
    };
    const zoneChip = window.getByTestId('zone-flow-chip');
    await goHome();

    // Pointing at the zone's tab opens it over the chip, which keeps its place; on the zone selected, the chip is beside it.
    await expect(zoneChip).toContainText('Inbox flow lands here');
    const chipX = async () => (await settledBox(zoneChip)).x;
    const atRest = await chipX();
    const tab = window.getByTestId('zone-tab');
    await tab.hover({ position: { x: 12, y: 12 } });
    await expect(tab.locator('.zone-tab-tools')).toHaveCSS('opacity', '1');
    expect(Math.abs((await chipX()) - atRest)).toBeLessThan(1);
    await tab.click({ position: { x: 12, y: 12 } });
    await expect.poll(chipX).toBeGreaterThan(atRest + 1);

    // The chip opens the flow board with the step that lands there picked.
    await zoneChip.click();
    await expect(flowBoard.locator('[data-testid="flow-board-step"][data-picked]')).toHaveAccessibleName('Ask support');

    for (const title of ['Can I export to CSV?', 'Login crashes']) {
      const reply = await fetch(made.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${made.secret}` }, body: JSON.stringify({ title }) });
      expect(reply.ok).toBe(true);
    }
    await goHome();

    // The job says the flow added it, and its trail opens on the flow board.
    const card = window.getByTestId('queue-card');
    await expect(card.locator('.listcard-row')).toContainText('Can I export to CSV?');
    await card.locator('.queue-counts').dblclick();
    const addedBy = window.getByTestId('queue-full').getByTestId('queue-added-by');
    await expect(addedBy).toContainText('Inbox queued it');
    await addedBy.getByRole('button').click();
    await expect(window.getByTestId('queue-full')).toHaveCount(0);
    await expect(window.getByTestId('flow-trail')).toContainText('Can I export to CSV?');

    // So does the tile of the agent it started.
    await goHome();
    const agentChip = tile(window).getByTestId('tile-flow');
    await expect(agentChip).toContainText('from Inbox', { timeout: 30_000 });
    await agentChip.click();
    await expect(window.getByTestId('flow-trail')).toContainText('Login crashes');
    await goHome();

    // The flow board deleted, its links go while that can still be undone, and are back once it is.
    const undo = await window.evaluate(async (id) => (await globalThis.window.agentBoard.boards.delete({ id, undoable: true })).undo!, made.board);
    await expect(zoneChip).toHaveCount(0);
    await expect(agentChip).toHaveCount(0);
    await window.evaluate((undo) => globalThis.window.agentBoard.boards.undoDelete(undo), undo);
    await expect(zoneChip).toHaveCount(1);
    await expect(agentChip).toHaveCount(1);

    // Without the flow, the job and the agent stay and nothing names it.
    await withDaemon(dataDir, (client) => client.call('intake.delete', { id: made.flow }));
    await goHome();
    await expect(card.locator('.listcard-row')).toContainText('Can I export to CSV?');
    await expect(zoneChip).toHaveCount(0);
    await expect(tile(window)).toHaveCount(1);
    await expect(agentChip).toHaveCount(0);
    await card.locator('.queue-counts').dblclick();
    await expect(window.getByTestId('queue-full')).toBeVisible();
    await expect(addedBy).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    keychain.remove();
  }
});
