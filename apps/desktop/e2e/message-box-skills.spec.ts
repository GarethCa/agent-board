import { expect } from '@playwright/test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agents, launch, openChat, sessionWindow, spawnAgent, TURN_MS } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir, browseForZone } from './launch.ts';
import { scratch } from './scratch.ts';

test('a / in the message box lists the skills to pick by key or pointer, and + puts one before what is typed', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    const chat = await openChat(window);
    await expect(chat.getByTestId('chat-assistant')).toHaveText(['Which database should I use, Postgres or SQLite?'], { timeout: TURN_MS });
    const [agent] = await agents(window);
    for (const [name, about] of [['tidy-attic', 'Tidies the attic'], ['tidy-barn', 'Tidies the barn']] as const) {
      const skill = join(agent!.cwd, '.claude', 'skills', name);
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, 'SKILL.md'), `---\nname: ${name}\ndescription: ${about}\nargument-hint: "[which shelf]"\n---\nTidy it.\n`);
    }
    const box = sessionWindow(window).getByLabel('Message to the agent');
    const list = window.getByRole('listbox', { name: 'Skills and commands' });
    const chosen = list.getByRole('option', { selected: true });

    // Typing narrows it, the arrows go round, and the keyboard stays in the box.
    await box.pressSequentially('/tidy');
    await expect(list.getByRole('option')).toHaveCount(2);
    await expect(chosen).toContainText('tidy-attic');
    await box.press('ArrowUp');
    await expect(chosen).toContainText('tidy-barn');
    await expect(window.locator('.skill-panel')).toContainText('Tidies the barn.');
    await expect(box).toBeFocused();

    // Esc shuts only the list, and it stays shut for the rest of the word.
    await box.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(box).toHaveValue('/tidy');
    await box.pressSequentially('-');
    await expect(list).toHaveCount(0);

    // A new / opens it; Enter picks and sends nothing; Backspace takes the whole name off again.
    await box.fill('');
    await box.pressSequentially('/tidy-b');
    await expect(chosen).toContainText('tidy-barn');
    await box.press('Enter');
    await expect(box).toHaveValue('/tidy-barn ');
    await expect(window.locator('.composer-skill')).toHaveText('/tidy-barn');
    await expect(window.locator('.composer-expects')).toContainText('[which shelf]');
    await box.press('Backspace');
    await expect(box).toHaveValue('/');
    await expect(list).toBeVisible();

    // From + with words in the box: Esc puts them back, and a pick goes before them.
    await box.fill('the top one');
    const add = sessionWindow(window).getByRole('button', { name: 'Add files, or use a skill' });
    await add.click();
    await window.getByRole('menuitem', { name: 'Use a skill or command' }).click();
    await expect(list).toBeVisible();
    await expect(box).toBeFocused();
    await box.press('Escape');
    await expect(box).toHaveValue('the top one');
    await add.click();
    await window.getByRole('menuitem', { name: 'Use a skill or command' }).click();
    await list.getByRole('option', { name: 'tidy-attic' }).click();
    await expect(box).toHaveValue('/tidy-attic the top one');
    await expect(box).toBeFocused();
    await expect(list).toHaveCount(0);

    // Sent, it shows with its name marked.
    await box.press('Enter');
    await expect(box).toHaveValue('');
    await expect(chat.locator('.chat-skill').last()).toHaveText('/tidy-attic', { timeout: TURN_MS });
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
