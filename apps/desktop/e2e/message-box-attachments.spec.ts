import { expect, type Locator } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { agents, launch, openChat, sessionWindow, spawnAgent, TURN_MS } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from './launch.ts';
import { scratch } from './scratch.ts';

const GRADIENT = fileURLToPath(new URL('./images/gradient.png', import.meta.url));

/** Drags a file made in the page, so with none behind it on the disk, over `target`, and lets go if `drop`. */
const drag = (target: Locator, drop: boolean) =>
  target.evaluate((element, drop) => {
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'made here.pdf', { type: 'application/pdf' }));
    for (const type of drop ? ['drop'] : ['dragenter', 'dragover']) element.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, drop);

test('images and files picked or dropped wait above the words, go to the agent as paths after them, and still show over them once the window is read afresh', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  // A folder of the test's own, for a file whose name a shell would read as commands.
  const files = join(dir, 'my files');
  mkdirSync(files);
  const awkward = join(files, "it's $(a) plan; 2026.pdf");
  writeFileSync(awkward, 'plan');
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    const chat = await openChat(window);
    await expect(chat.getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?'], { timeout: TURN_MS });
    const box = sessionWindow(window).locator('.composer');
    const send = box.getByRole('button', { name: 'Send' });
    const attached = box.getByTestId('attachment');
    await expect(send).toHaveAttribute('aria-disabled', 'true');

    // Set on the box's own field for files, so no file picker opens.
    await box.getByTestId('composer-files').setInputFiles([GRADIENT, awkward]);
    await expect(attached).toHaveCount(2);
    await expect(attached.nth(0).locator('canvas')).toBeVisible();
    await expect(attached.nth(1)).toContainText('PDF, 4 bytes');
    await expect(send).not.toHaveAttribute('aria-disabled', 'true');

    // Dropped on the box: it says what a drop does, and one with no file behind it holds Send until it is removed.
    await drag(box, false);
    await expect(box.locator('.composer-field')).toHaveAttribute('data-over', 'true');
    await drag(box, true);
    await expect(box.locator('.composer-field')).not.toHaveAttribute('data-over', 'true');
    await expect(attached).toHaveCount(3);
    await expect(attached.nth(2)).toContainText('there is no file behind it');
    await expect(send).toHaveAttribute('aria-disabled', 'true');
    await expect(window.getByTestId('board-image')).toHaveCount(0);
    await box.getByRole('button', { name: 'Remove made here.pdf' }).click();

    await box.getByLabel('Message to the agent').fill('Postgres');
    await send.click();
    await expect(attached).toHaveCount(0);
    // What the agent was sent: the words, the image's copy, and the file where it is, escaped.
    const [agent] = await agents(window);
    const lastSent = () =>
      window.evaluate(async (sessionId) => {
        const { entries } = await globalThis.window.agentBoard.agents.transcript(sessionId, 0);
        return entries.flatMap((entry) => (entry.kind === 'user' ? [entry.text] : [])).at(-1);
      }, agent!.sessionId);
    await expect.poll(lastSent, { timeout: TURN_MS }).toMatch(/^Postgres .*pasted-images/);
    expect(await lastSent()).toContain("my\\ files/it\\'s\\ \\$\\(a\\)\\ plan\\;\\ 2026.pdf");

    // Read afresh, the window has only the transcript to go by. The agent's chat opens again by itself.
    await window.reload();
    const said = chat.getByTestId('chat-user').last();
    await expect(said.getByTestId('attachment')).toHaveCount(2, { timeout: TURN_MS });
    await expect(said.getByTestId('attachment').nth(0).locator('canvas')).toBeVisible();
    await expect(said.getByTestId('attachment').nth(1)).toContainText('PDF, 4 bytes');
    await expect(said).toContainText('Postgres');
    await expect(said).not.toContainText('pasted-images');
    await expect(said).not.toContainText('my\\ files');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
