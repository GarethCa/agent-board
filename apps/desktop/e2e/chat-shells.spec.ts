import { expect } from '@playwright/test';
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agents, ENVELOPE, launch, pickChatLook, sessionWindow, spawnAgent, tile, transcriptIn, TURN_MS } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

test("a background shell shows in the chat: running on its command and above the message box, its last lines in the Background card, its command found from there, and how it ended", async () => {
  // The fake claude runs its prompt as a background command, and takes up a turn when it ends.
  const { dir, repo, env } = scratch('background');
  const dataDir = tempDataDir();
  const stop = join(dir, 'stop');
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', `echo "ready on port 5173"; until [ -e '${stop}' ]; do sleep 0.2; done`, { name: 'server' });
    await tile(window).filter({ hasText: 'server' }).dblclick();
    const session = sessionWindow(window);
    await session.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();

    // On its command, or beside the steps it is folded in; and above the message box.
    const badge = session.getByTestId('shell-badge').or(session.getByTestId('shell-chip'));
    await expect(badge).toHaveAttribute('data-state', 'running', { timeout: TURN_MS });
    const bar = session.getByTestId('shell-bar').getByRole('button');
    await expect(bar).toContainText('1 shell running');
    const card = session.getByTestId('shells-card');
    await expect(card).toHaveCount(0);

    // What is flashed, as it starts: only what a press opens in the sidebar, and once.
    await window.evaluate(() => {
      const flashes: string[] = [];
      Object.assign(globalThis, { flashes });
      document.addEventListener('animationstart', (event) => {
        if (event.animationName === 'chat-jumped') flashes.push((event.target as HTMLElement).dataset.testid ?? '');
      });
    });
    const flashed = () => window.evaluate(() => (globalThis as unknown as { flashes: string[] }).flashes);

    // The bar opens the card at the shell's last lines, in the sidebar's Now whichever shelf it was on, and closes it.
    const sidebar = session.getByTestId('agent-shelves');
    const inSidebar = sidebar.getByTestId('shells-card');
    await sidebar.getByRole('tab', { name: 'Setup' }).click();
    await bar.click();
    await expect(inSidebar.getByTestId('shell-lines')).toHaveText('ready on port 5173');
    await expect(sidebar.getByTestId('page-status-line')).toBeVisible();
    await expect(inSidebar).toBeFocused();
    await expect.poll(flashed).toEqual(['shells-card']);
    await bar.click();
    await expect(card).toHaveCount(0);

    // With another shelf picked the open card is out of sight, and the bar brings it back. Escape closes it alone.
    await bar.click();
    await expect.poll(flashed).toHaveLength(2);
    await sidebar.getByRole('tab', { name: 'Setup' }).click();
    await expect(card).toHaveCount(0);
    await expect(bar).toHaveAttribute('aria-expanded', 'false');
    await bar.click();
    await expect(inSidebar).toBeFocused();
    await expect.poll(flashed).toHaveLength(3);
    await window.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(session).toBeVisible();
    await expect(bar).toBeFocused();

    // The sidebar collapsed under it: it goes above the bar, still open and with the keyboard. Opening it there opens no sidebar.
    await bar.click();
    await expect(inSidebar).toBeFocused();
    await expect.poll(flashed).toHaveLength(4);
    await window.keyboard.press('Meta+i');
    await expect(session.locator('.shell-tray').getByTestId('shells-card')).toBeFocused();
    await expect(inSidebar).toHaveCount(0);
    await expect(card.getByTestId('shell-lines')).toHaveText('ready on port 5173');
    await window.keyboard.press('Escape');
    await expect(bar).toBeFocused();
    await bar.click();
    await expect(session.locator('.shell-tray').getByTestId('shells-card')).toBeFocused();
    await expect(inSidebar).toHaveCount(0);
    await bar.click();
    await expect(card).toHaveCount(0);

    // Closed there by a press, it leaves the sidebar on the shelf that was picked.
    await window.keyboard.press('Meta+i');
    await badge.click();
    await expect(inSidebar).toBeFocused();
    await expect.poll(flashed).toEqual(['shells-card', 'shells-card', 'shells-card', 'shells-card', 'shell-card-one']);
    // Shown again with its shelf, by no press of its own, it is not flashed.
    await sidebar.getByRole('tab', { name: 'Setup' }).click();
    await sidebar.getByRole('tab', { name: 'Now' }).click();
    await expect(inSidebar).toBeVisible();
    await sidebar.getByRole('tab', { name: 'Setup' }).click();
    await window.keyboard.press('Meta+i');
    await expect(session.locator('.shell-tray').getByTestId('shells-card')).toBeVisible();
    await badge.click();
    await expect(card).toHaveCount(0);
    await window.keyboard.press('Meta+i');
    await expect(sidebar.getByRole('tab', { name: 'Setup' })).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Meta+i');
    expect(await flashed()).toHaveLength(5);

    // Show in chat, from the end of a reply that fills the window, opens the fold the command is in and scrolls to it.
    await pickChatLook(session, 'Folded');
    const text = Array.from({ length: 80 }, (_, line) => `Line ${line + 1} of a long reply.`).join('\n\n');
    const reply = { ...ENVELOPE, type: 'assistant', message: { id: 'msg_long', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text }], stop_reason: 'end_turn' } };
    appendFileSync(transcriptIn(join(dir, 'home'), 'Claude'), `${JSON.stringify(reply)}\n`);
    await expect(session.getByText('Line 80 of a long reply.')).toBeInViewport();
    const command = session.getByTestId('chat-tool');
    await expect(command).toHaveCount(0);
    await expect(session.getByTestId('shell-chip')).not.toBeInViewport();
    await bar.click();
    await card.getByRole('button', { name: 'Show in chat' }).click();
    await expect(command).toHaveCount(1);
    await expect(command).toBeInViewport();
    await bar.click();
    await expect(card).toHaveCount(0);

    // The badge opens the card too. Its command ends: the badge says so, the bar goes, and the card stays until it is closed.
    await badge.click();
    await expect(card.getByTestId('shell-lines')).toHaveText('ready on port 5173');
    writeFileSync(stop, '');
    await expect(badge).toHaveAttribute('data-state', 'finished', { timeout: TURN_MS });
    await expect(badge).toContainText('finished in');
    await expect(bar).toHaveCount(0);
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card).toHaveCount(0);
  } finally {
    // The command outlives a failed test otherwise.
    writeFileSync(stop, '');
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a running workflow shows in the chat and on the tile: its name, the phase it is at, its agents with what each does, and how it ended', async () => {
  // The fake claude launches a workflow of two agents, one done, and takes up a turn when it ends.
  const { dir, repo, env } = scratch('workflow');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Review the cart', { name: 'reviewer' });
    const [agent] = await agents(window);
    const reviewer = tile(window).filter({ hasText: 'reviewer' });
    const strip = reviewer.getByTestId('tile-command');
    await expect(strip).toContainText('review-cart', { timeout: TURN_MS });
    await expect(reviewer.getByTestId('tile-mark')).toHaveAttribute('title', /on a workflow/i);

    await reviewer.dblclick();
    const session = sessionWindow(window);
    await session.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
    const badge = session.getByTestId('shell-badge').or(session.getByTestId('shell-chip'));
    await expect(badge).toHaveAttribute('data-state', 'running');
    const bar = session.getByTestId('shell-bar').getByRole('button');
    await expect(bar).toContainText('1 workflow running');
    await expect(bar).toContainText('review-cart · Check');

    await bar.click();
    const run = session.getByTestId('shells-card').getByTestId('workflow-run');
    await expect(run.locator('.workflow-phases')).toHaveText(/Read.*1 done.*Check.*1 running/);
    await expect(run.locator('.workflow-agent')).toHaveCount(1);
    await expect(run.locator('.workflow-agent')).toContainText('check:cart');
    await expect(run.getByText('read:cart')).toHaveCount(0);
    await run.getByRole('button', { name: '1 done' }).click();
    await expect(run.getByText('read:cart')).toBeVisible();

    // Its end: the badge says so, the bar goes, and its row says what it came to until the card is closed.
    writeFileSync(join(agent!.worktree, 'done'), '');
    await expect(badge).toHaveAttribute('data-state', 'finished', { timeout: TURN_MS });
    await expect(session.getByTestId('shell-bar')).toHaveCount(0);
    await expect(run).toContainText('2 agents');
    await expect(run.locator('.workflow-agent')).toHaveCount(0);
    await expect(strip).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
