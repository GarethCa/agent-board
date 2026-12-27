// The app's crew prefabs: the crew library from the board menu, a prefab's own board (a built-in copied under a name
// of your own, changed, its problems listed at Save), Settings › Crew library (open, import, delete), Save as prefab… from
// an agent's tile, a board with changes not saved never swapped for another, and each way a crew starts:
// New agent's Crew, a zone's ⋯, and ⌘K, through the one prompt box. A started crew's card is on the board, and its
// crew stops from it on the user's yes.
import { expect, type Page } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LibraryPrefab } from '@agent-board/daemon/protocol';
import { run, tokenOf, withDaemon } from './board-helpers.ts';
import { agents, launch, pickZone, screen, sessionWindow, SHELL_ENV, spawnAgent, tile, tileAction, TURN_MS, windowKey, zoneNamed, zones } from './agent-helpers.ts';
import { makeRepo } from './demo-board.ts';
import { test, browseForZone, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { openSettings } from './settings-helpers.ts';
import { scratch } from './scratch.ts';

/** The app's crew prefab library, as the app reads it. */
const prefabs = (page: Page): Promise<LibraryPrefab[]> => page.evaluate(async () => (await window.agentBoard.orchestrators.prefabs()).prefabs);

const library = (page: Page) => page.getByRole('dialog', { name: 'Crew library', exact: true });
const promptBox = (page: Page) => page.getByRole('dialog', { name: 'Start a crew', exact: true });
const card = (page: Page, name: string) => library(page).getByTestId('prefab-card').filter({ hasText: name });
/** A running crew's card on the board, by what its crew was asked. */
const crewCard = (page: Page, asked: string) => page.getByTestId('crew-card').filter({ hasText: asked });

async function openLibrary(page: Page) {
  await page.getByTestId('board-menu').getByRole('button').first().click();
  await page.getByRole('button', { name: 'Crew library' }).click();
  await expect(library(page)).toBeVisible();
}

test('a prefab changes on its own board, problems listed at Save; Settings › Crew library opens, imports and deletes one; Save as prefab… from a tile', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await openLibrary(window);

    await expect(card(window, 'Implementer + reviewer')).toContainText('Built in');
    await expect(card(window, 'Implementer + reviewer')).toContainText('3 rounds');
    await expect(card(window, 'Lead and crew')).toContainText('lead decides');
    // A built-in opens as a copy, on its own board, to save as new.
    await card(window, 'Implementer + reviewer').getByRole('button', { name: 'Copy' }).click();
    const board = window.getByTestId('prefab-board');
    const name = board.getByRole('textbox', { name: 'Prefab name' });
    await expect(name).toHaveValue('Implementer + reviewer (copy)');
    await name.fill('Pair and design');
    await board.getByRole('combobox', { name: 'Stop after' }).selectOption('4');

    // Your prompt's Kind turns it into a clock in place, its settings shown; Undo turns it back.
    await board.getByTestId('prefab-prompt').click();
    await board.getByRole('group', { name: 'Kind' }).getByRole('button', { name: 'Clock' }).click();
    await expect(board.getByRole('combobox', { name: 'When' })).toBeVisible();
    await board.getByRole('button', { name: 'Undo' }).click();
    await expect(board.getByTestId('prefab-prompt')).toBeVisible();

    // An agent with no line in is listed at Save, not refused as it is drawn; Undo takes it off again.
    await board.getByTestId('prefab-board-add').click();
    await window.getByRole('menuitem', { name: 'Reviewer' }).click();
    await board.getByTestId('prefab-board-save').click();
    await expect(board.getByTestId('prefab-problems')).toContainText('is reached from no input');
    expect((await prefabs(window)).some((prefab) => prefab.name === 'Pair and design')).toBe(false);
    await board.getByRole('button', { name: 'Undo' }).click();
    await board.getByTestId('prefab-board-save').click();
    await expect(board.getByTestId('prefab-ready')).toBeVisible();
    await expect.poll(async () => (await prefabs(window)).find((prefab) => prefab.name === 'Pair and design')).toMatchObject({ roundLimit: 4, builtIn: false });
    const kept = (await prefabs(window)).find((prefab) => prefab.name === 'Pair and design')!;
    // Where each one was, for the next time it opens: its agents, its pills and its loop gate, and Your prompt's as before.
    expect(Object.keys(kept.places ?? {}).length).toBe(kept.members.length + (kept.inputs?.length ?? 0) + (kept.gates?.length ?? 0) + 1);
    await board.getByTestId('prefab-board-back').click();
    await expect(board).toBeHidden();

    // Settings › Crew library: yours, marked new, with the built-ins folded under them.
    const settings = await openSettings(window, 'prefabs.library');
    const row = settings.getByTestId('prefabs-row').filter({ hasText: 'Pair and design' });
    await expect(row).toContainText('new');
    await expect(settings.getByRole('button', { name: /Built in · \d/ })).toHaveAttribute('aria-expanded', 'false');

    // Open shows it on its board in the board's window.
    await row.hover();
    await row.getByTestId('prefabs-open').click();
    await expect(name).toHaveValue('Pair and design');
    await board.getByTestId('prefab-board-back').click();
    await expect(board).toBeHidden();

    // A file imported opens on its board, and is added only by Save.
    const file = join(dir, 'docs.crew.json');
    writeFileSync(
      file,
      JSON.stringify({
        agentBoardCrewPrefab: 1,
        name: 'Docs pass',
        members: [
          { id: 'writer', role: 'implementer', starts: 'prompt' },
          { id: 'checker', role: 'reviewer', starts: 'handoff' },
        ],
      }),
    );
    await pickFolderNext(app, file);
    await settings.getByRole('button', { name: 'Import a file…' }).click();
    await expect(name).toHaveValue('Docs pass');
    expect((await prefabs(window)).some((prefab) => prefab.name === 'Docs pass')).toBe(false);
    await board.getByTestId('prefab-board-save').click();
    await expect(settings.getByTestId('prefabs-row').filter({ hasText: 'Docs pass' })).toBeVisible();
    await board.getByTestId('prefab-board-back').click();

    // Delete asks first, in its row.
    await row.hover();
    await row.getByRole('button', { name: 'More for Pair and design' }).click();
    await settings.getByRole('menuitem', { name: 'Delete…' }).click();
    await expect(settings.getByText('It can’t be got back.')).toBeVisible();
    await settings.getByTestId('prefabs-delete').click();
    await expect(row).toHaveCount(0);
    expect((await prefabs(window)).some((prefab) => prefab.name === 'Pair and design')).toBe(false);

    // Save as prefab… from an agent's tile keeps its role and AI, never its chat: saved at once, then open on its
    // board with the agent picked, where Save saves over it.
    await spawnAgent(window, 'monorepo', 'Tidy the docs', { name: 'Docs tidier' });
    await tileAction(tile(window).first(), 'Save as prefab…', 'Agent');
    const saving = window.getByTestId('save-as-prefab');
    await expect(saving).toContainText('this chat and your first message');
    await saving.getByRole('textbox', { name: 'Prefab name' }).fill('Tidier');
    await saving.getByTestId('save-as-prefab-save').click();
    await expect(name).toHaveValue('Tidier');
    await expect(board.getByRole('textbox', { name: 'Agent name' })).toHaveValue('Docs tidier');
    const tidier = (await prefabs(window)).find((prefab) => prefab.name === 'Tidier')!;
    expect(tidier.members).toMatchObject([{ name: 'Docs tidier', starts: 'prompt', template: null }]);
    expect(JSON.stringify(tidier)).not.toContain('Tidy the docs');

    // Changed and not saved, it stays open when Settings asks for another, and says why.
    await board.getByRole('textbox', { name: 'Agent name' }).fill('Docs tidy');
    const docs = settings.getByTestId('prefabs-row').filter({ hasText: 'Docs pass' });
    await docs.hover();
    await docs.getByTestId('prefabs-open').click();
    await expect(window.getByText('Save or leave the prefab that’s open first')).toBeVisible();
    await expect(name).toHaveValue('Tidier');
    await board.getByTestId('prefab-board-save').click();
    // The agent is still picked, so the panel is its own: the name's hint says it saved.
    await expect(board.getByTestId('prefab-board-saved')).toHaveText('· saved');
    await expect.poll(async () => (await prefabs(window)).filter((prefab) => prefab.name === 'Tidier').map((prefab) => prefab.members[0]?.name)).toEqual(['Docs tidy']);
    // Saved, it gives way.
    await docs.hover();
    await docs.getByTestId('prefabs-open').click();
    await expect(name).toHaveValue('Docs pass');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

/** Saves a prefab whose builder is on Codex. */
const saveCodexPair = (page: Page) =>
  page.evaluate(() =>
    window.agentBoard.orchestrators.savePrefab({
      name: 'Codex pair',
      icon: 'crew',
      purpose: '',
      roundLimit: 2,
      onBoard: 'card',
      members: [
        { id: 'impl', role: 'implementer', name: null, harness: 'codex', model: null, effort: null, template: null, starts: 'prompt', subagents: [] },
        { id: 'review', role: 'reviewer', name: null, harness: 'claude', model: null, effort: null, template: null, starts: 'handoff', subagents: [] },
      ],
    }),
  );

/** A prefab of the user's own that starts one agent: the menus list it, as they don't a built-in of one. */
const saveSoloHelper = (page: Page) =>
  page.evaluate(() =>
    window.agentBoard.orchestrators.savePrefab({
      name: 'Tidier',
      icon: 'crew',
      purpose: 'One agent that tidies up',
      roundLimit: 1,
      onBoard: 'card',
      members: [{ id: 'tidier', role: null, name: null, harness: 'claude', model: null, effort: null, template: null, starts: 'prompt', subagents: [] }],
    }),
  );

test('a crew starts in the right zone from every entry point, through one prompt box, its round limit for this crew alone', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await pickFolderNext(app, makeRepo(dir, 'api'));
    await browseForZone(window);
    const zoneList = await zones(window);
    const idOf = (name: string) => zoneList.find((zone) => zone.name === name)!.id;
    const web = zoneNamed(window, 'monorepo');
    const api = zoneNamed(window, 'api');
    const box = promptBox(window);
    const sheet = window.getByRole('dialog', { name: 'New agent' });

    // New agent's Crew in the second zone: picking one opens its prompt box in the sheet's place, naming the zone.
    await api.getByRole('button', { name: 'New agent' }).click();
    await sheet.getByRole('group', { name: 'Start' }).getByRole('button', { name: 'Crew' }).click();
    await sheet.getByRole('button', { name: /Implementer \+ reviewer/ }).click();
    await expect(sheet).toBeHidden();
    await expect(box.getByRole('heading')).toHaveText('Implementer + reviewer in api');
    await expect(box).toContainText('after Impl hands off');
    await expect(box.getByRole('button', { name: /Start crew/ })).toBeDisabled();
    // Cancel goes back to the sheet it was picked in.
    await box.getByRole('button', { name: 'Cancel' }).click();
    await sheet.getByRole('button', { name: /Implementer \+ reviewer/ }).click();
    const prompt = box.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('Add a footer');
    await box.getByRole('combobox', { name: 'Round limit' }).selectOption('5');
    // ⌘↵ starts it, once, however fast it is pressed.
    await prompt.press('ControlOrMeta+Enter');
    await prompt.press('ControlOrMeta+Enter').catch(() => {});
    await expect(box).toBeHidden();
    await expect.poll(async () => (await agents(window)).filter((agent) => agent.description === 'Add a footer').map((agent) => agent.zoneId)).toEqual([idOf('api')]);
    // Its builder's tile is shown: selected, as there is nothing else of the crew to see yet.
    await expect(window.locator('.react-flow__node.selected').filter({ hasText: 'Add a footer' })).toBeVisible();
    // Still one, now the start has settled: the second press started nothing.
    expect((await agents(window)).filter((agent) => agent.description === 'Add a footer')).toHaveLength(1);
    expect((await prefabs(window)).find((prefab) => prefab.name === 'Implementer + reviewer')?.roundLimit).toBe(3);
    // Its card is on the board: what it was asked, its round of the five asked for, and a row for each member.
    const footer = crewCard(window, 'Add a footer');
    await expect(footer.getByTestId('crew-card-round')).toHaveText('round 1 of 5');
    await expect(footer.getByTestId('crew-card-row')).toHaveCount(2);

    // The sheet remembers a crew was started, and a crew from its library starts in its zone. Starting the crew moved
    // the board to its tile, so the zone is brought back into view first.
    await window.getByRole('button', { name: /^Fit view/ }).click();
    await api.getByRole('button', { name: 'New agent' }).click();
    await expect(sheet.getByRole('group', { name: 'Start' }).getByRole('button', { name: 'Crew' })).toHaveAttribute('aria-pressed', 'true');
    await sheet.getByRole('button', { name: 'Crew library…' }).click();
    await card(window, 'Spike + reviewer').getByRole('button', { name: 'Start' }).click();
    await expect(box.getByRole('heading')).toHaveText('Spike + reviewer in api');
    await box.getByRole('button', { name: 'Cancel' }).click();
    await library(window).getByRole('button', { name: 'Done' }).click();
    await sheet.getByRole('button', { name: 'Cancel' }).click();

    // A zone's ⋯ › New crew names that zone.
    await web.getByRole('button', { name: 'Zone options' }).click();
    await window.getByRole('menuitem', { name: 'New crew' }).click();
    await window.getByRole('menuitem', { name: /^Spike \+ reviewer/ }).press('Enter');
    await expect(box.getByRole('heading')).toHaveText('Spike + reviewer in monorepo');
    await box.getByRole('button', { name: 'Cancel' }).click();

    // ⌘K: ↵ opens the crew, and no agent starts named for what was typed. Its guess at the zone can be changed.
    const before = (await agents(window)).length;
    await window.keyboard.press(windowKey('k'));
    await window.getByRole('dialog', { name: 'Jump to a session, zone or setting' }).getByRole('combobox', { name: 'Jump to a session, zone or setting' }).fill('spike');
    await window.keyboard.press('Enter');
    await expect(box).toContainText('Spike + reviewer');
    await pickZone(box, 'monorepo');
    expect(await agents(window)).toHaveLength(before);
    await box.getByRole('button', { name: 'Cancel' }).click();

    // The board's right-click: its Zone starts on the zone nearest the click, and a crew starts there. One agent is a
    // start, not a crew. The built-ins of one agent aren't listed; the user's own is.
    await saveSoloHelper(window);
    const apiBox = (await api.boundingBox())!;
    const nearest = 'api';
    await window.locator('.react-flow__pane').click({ button: 'right', position: { x: apiBox.x + apiBox.width / 2, y: apiBox.y + apiBox.height + 24 } });
    await window.getByRole('menuitem', { name: 'More', exact: true }).press('ArrowRight');
    await window.getByRole('menuitem', { name: 'New crew' }).press('ArrowRight');
    await expect(window.getByRole('menuitem', { name: /^Tidier/ })).toBeVisible();
    await expect(window.getByRole('menuitem', { name: /^(Plain agent|Just the chat)/ })).toHaveCount(0);
    await window.getByRole('menuitem', { name: /^Tidier/ }).press('Enter');
    await expect(box.getByRole('button', { name: `Zone: ${nearest}`, exact: true })).toBeVisible();
    await expect(box.getByRole('button', { name: /^Start/ })).toHaveText(/^Start(?! crew)/);
    await box.getByRole('textbox', { name: 'Prompt' }).fill('Tidy up');
    await box.getByRole('button', { name: /^Start/ }).click();
    await expect.poll(async () => (await agents(window)).filter((agent) => agent.description === 'Tidy up').map((agent) => agent.zoneId)).toEqual([idOf(nearest)]);

    // A prefab with a Codex member says what New agent says first, once, and Back keeps the prompt.
    await saveCodexPair(window);
    // Saved with no reload of the zone: its ⋯ lists it, as it does one added from a shell.
    await api.getByRole('button', { name: 'Zone options' }).click();
    await window.getByRole('menuitem', { name: 'New crew' }).click();
    await window.getByRole('menuitem', { name: /^Codex pair/ }).press('Enter');
    await box.getByRole('textbox', { name: 'Prompt' }).fill('Port it');
    await box.getByRole('button', { name: /Start crew/ }).click();
    const notice = window.getByRole('dialog', { name: 'About Codex hooks' });
    await notice.getByRole('button', { name: 'Back' }).click();
    await expect(box.getByRole('textbox', { name: 'Prompt' })).toHaveValue('Port it');
    await box.getByRole('button', { name: 'Cancel' }).click();

    // The crew itself holds the round limit asked for.
    await api.getByRole('button', { name: 'New shell in zone' }).click();
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await run(window, 'agent-board crew');
    await expect(screen(window)).toContainText(/Implementer \+ reviewer +round \d of 5/, { timeout: TURN_MS });

    // A crew stops from its card, on the user's yes: the card then says so, and can be taken off the board.
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await expect(sessionWindow(window)).toBeHidden();
    await footer.locator('.crew-card-title').click();
    await window.getByRole('button', { name: 'Stop crew', exact: true }).click();
    const stop = window.getByRole('alertdialog', { name: 'Stop this crew?' });
    await expect(stop).toContainText('Add a footer');
    await stop.getByRole('button', { name: 'Stop crew' }).click();
    await expect(footer.getByTestId('crew-card-label')).toHaveText('Stopped');
    await expect(window.getByRole('button', { name: 'Stop crew', exact: true })).toBeHidden();
    await window.getByRole('button', { name: 'Take it off the board' }).click();
    await expect(footer).toHaveCount(0);
    // Its agents stay as they were.
    expect((await agents(window)).filter((agent) => agent.description === 'Add a footer')).toHaveLength(1);

    // Taking a running crew's card off the board asks to stop its crew first, from its key as from its button: the
    // card stays drawn while the question waits, and on a no its crew runs on.
    await window.evaluate((zoneId) => globalThis.window.agentBoard.orchestrators.startPrefab({ name: 'Spike + reviewer', prompt: 'Try a cache', zoneId }), idOf('monorepo'));
    const cache = crewCard(window, 'Try a cache');
    const remove = window.getByRole('alertdialog', { name: 'Stop this crew and take its card off the board?' });
    await cache.locator('.crew-card-title').click();
    await window.keyboard.press('Backspace');
    await expect(remove).toContainText('Try a cache');
    await expect(cache).toBeVisible();
    await remove.getByRole('button', { name: 'Cancel' }).click();
    await expect(remove).toBeHidden();
    await expect(cache).toBeVisible();
    await expect(cache.getByTestId('crew-card-label')).toHaveCount(0);
    await expect(window.getByRole('button', { name: 'Stop crew', exact: true })).toBeVisible();

    await cache.locator('.crew-card-title').click();
    await window.keyboard.press('Backspace');
    await expect(cache).toBeVisible();
    await remove.getByRole('button', { name: 'Stop and remove' }).click();
    // Gone, so its crew stopped: the daemon keeps a running crew's card.
    await expect(cache).toHaveCount(0);
    expect((await agents(window)).filter((agent) => agent.description === 'Try a cache')).toHaveLength(1);

    // Its button asks the same.
    await window.evaluate((zoneId) => globalThis.window.agentBoard.orchestrators.startPrefab({ name: 'Spike + reviewer', prompt: 'Try a queue', zoneId }), idOf('monorepo'));
    const queue = crewCard(window, 'Try a queue');
    await queue.locator('.crew-card-title').click();
    await window.getByRole('button', { name: 'Stop crew and take its card off the board' }).click();
    await expect(remove).toContainText('Try a queue');
    await remove.getByRole('button', { name: 'Stop and remove' }).click();
    await expect(queue).toHaveCount(0);

    // Two running crews' cards deleted together are asked about once, each by what it was asked, and both stop.
    for (const prompt of ['Try a heap', 'Try a stack']) {
      await window.evaluate(([zoneId, asked]) => globalThis.window.agentBoard.orchestrators.startPrefab({ name: 'Spike + reviewer', prompt: asked!, zoneId: zoneId! }), [idOf('monorepo'), prompt]);
    }
    const heap = crewCard(window, 'Try a heap');
    const stack = crewCard(window, 'Try a stack');
    await heap.locator('.crew-card-title').click();
    await stack.locator('.crew-card-title').click({ modifiers: ['Shift'] });
    await window.keyboard.press('Backspace');
    const both = window.getByRole('alertdialog', { name: 'Delete selection?' });
    await expect(both).toContainText('The crew asked “Try a heap” is stopped');
    await expect(both).toContainText('The crew asked “Try a stack” is stopped');
    await expect(heap).toBeVisible();
    await expect(stack).toBeVisible();
    await both.getByRole('button', { name: 'Delete' }).click();
    await expect(heap).toHaveCount(0);
    await expect(stack).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a zone’s ▾ beside + agent offers New agent first, then the library, and a crew picked there starts in the zone', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const [zone] = await zones(window);
    const web = zoneNamed(window, 'monorepo');
    const box = promptBox(window);

    // New agent first: it opens the New agent sheet, as + agent does.
    await web.getByRole('button', { name: 'More ways to start' }).click();
    await expect(window.getByRole('menuitem').first()).toHaveText(/^New agent/);
    await window.getByRole('menuitem', { name: 'New agent' }).click();
    const sheet = window.getByRole('dialog', { name: 'New agent' });
    await expect(sheet.getByLabel('Task')).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    // A prefab from the library opens its prompt box for this zone, and its crew starts there.
    await web.getByRole('button', { name: 'More ways to start' }).click();
    await window.getByRole('menuitem', { name: /^Implementer \+ reviewer/ }).click();
    await expect(box.getByRole('heading')).toHaveText('Implementer + reviewer in monorepo');
    await box.getByRole('textbox', { name: 'Prompt' }).fill('Add a header');
    await box.getByRole('button', { name: /Start crew/ }).click();
    await expect(box).toBeHidden();
    await expect.poll(async () => (await agents(window)).filter((agent) => agent.description === 'Add a header').map((agent) => agent.zoneId)).toEqual([zone!.id]);
    await expect(crewCard(window, 'Add a header').getByTestId('crew-card-row')).toHaveCount(2);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Drafts a crew prefab of one builder named `name`, as the agent whose token is `token` does, assuming `assumptions`. */
const draftPrefab = (dataDir: string, token: string, name: string, assumptions: { text: string; about: string }[] = []) =>
  withDaemon(dataDir, (client) =>
    client.call('board.draftPrefab', {
      token,
      text: JSON.stringify({ agentBoardCrewPrefab: 1, name, members: [{ id: 'writer', role: 'implementer', starts: 'prompt' }] }),
      assumptions,
    }),
  );

test('a draft an agent made opens from Settings › Crew library › Drafts on its board: kept for later, saved to the library, or discarded', async () => {
  const { dir, repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Print your board identity');
    const [drafter] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, drafter!.sessionId));
    const assumptions = [{ text: 'One writer is enough', about: 'writer' }];
    await draftPrefab(dataDir, token, 'Drafted docs', assumptions);
    await draftPrefab(dataDir, token, 'Drafted spike', assumptions);

    const settings = await openSettings(window, 'prefabs.library');
    const drafts = settings.getByTestId('prefabs-drafts');
    const row = (name: string) => drafts.getByTestId('prefabs-draft').filter({ hasText: name });
    const board = window.getByTestId('prefab-board');
    const name = board.getByRole('textbox', { name: 'Prefab name' });
    const leave = window.getByRole('alertdialog', { name: /^Save / });

    // Opened, it shows on its board with what its drafter assumed; leaving asks, and Keep keeps it for later.
    await row('Drafted docs').getByTestId('prefabs-draft-open').click();
    await expect(name).toHaveValue('Drafted docs');
    await expect(board.getByTestId('prefab-draft')).toContainText('One writer is enough');
    await board.getByTestId('prefab-board-back').click();
    await leave.getByTestId('prefab-draft-keep').click();
    await expect(board).toBeHidden();
    await expect(row('Drafted docs')).toHaveCount(1);

    // Saved to the library from its note, it is the user's prefab, and no longer a draft.
    await row('Drafted docs').getByTestId('prefabs-draft-open').click();
    await board.getByTestId('prefab-draft-save').click();
    await expect.poll(async () => (await prefabs(window)).some((prefab) => prefab.name === 'Drafted docs')).toBe(true);
    await expect(row('Drafted docs')).toHaveCount(0);
    await board.getByTestId('prefab-board-back').click();
    await expect(board).toBeHidden();
    await expect(settings.getByTestId('prefabs-row').filter({ hasText: 'Drafted docs' }).first()).toBeVisible();

    // Discarded as it is left, it is gone, and never reached the library.
    await row('Drafted spike').getByTestId('prefabs-draft-open').click();
    await expect(name).toHaveValue('Drafted spike');
    await board.getByTestId('prefab-board-back').click();
    await leave.getByRole('button', { name: 'Discard' }).click();
    await expect(board).toBeHidden();
    await expect(row('Drafted spike')).toHaveCount(0);
    expect((await prefabs(window)).some((prefab) => prefab.name === 'Drafted spike')).toBe(false);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a draft an agent made is a click away from Needs you, the crew library and ⌘K, and shows what it will start', async () => {
  const { dir, repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Print your board identity');
    const [drafter] = await agents(window);
    const token = await withDaemon(dataDir, (client) => tokenOf(client, drafter!.sessionId));
    await draftPrefab(dataDir, token, 'Drafted review');
    const board = window.getByTestId('prefab-board');
    const name = board.getByRole('textbox', { name: 'Prefab name' });
    const note = board.getByTestId('prefab-draft');
    const back = async () => {
      await board.getByTestId('prefab-board-back').click();
      await window.getByRole('alertdialog', { name: /^Save / }).getByTestId('prefab-draft-keep').click();
      await expect(board).toBeHidden();
    };

    // Needs you: who drafted which crew, and Open shows it on its board with what it will start.
    if (!(await window.getByTestId('needs-you-inbox').isVisible())) await window.getByTestId('inbox-count').dispatchEvent('click');
    const row = window.getByTestId('needs-you-inbox').getByTestId('inbox-draft');
    await expect(row).toContainText(`${drafter!.name} drafted a crew: Drafted review`);
    await row.getByRole('button', { name: 'Open Drafted review' }).click();
    await expect(name).toHaveValue('Drafted review');
    await expect(note.getByTestId('prefab-draft-review')).toContainText('Builder');
    await back();

    // ⌘K, by its name.
    await window.keyboard.press(windowKey('k'));
    const spotlight = window.getByTestId('spotlight');
    await spotlight.getByRole('combobox').fill('Drafted review');
    await expect(spotlight.getByTestId('spotlight-row').first()).toContainText('Draft by');
    await window.keyboard.press('Enter');
    await expect(name).toHaveValue('Drafted review');

    // Start saves it to the library and opens its prompt box.
    await note.getByTestId('prefab-draft-start').click();
    await expect(promptBox(window)).toBeVisible();
    await expect.poll(async () => (await prefabs(window)).some((prefab) => prefab.name === 'Drafted review')).toBe(true);
    await window.keyboard.press('Escape');
    await expect(promptBox(window)).toBeHidden();

    // The crew library lists a draft first, to review; Discard asks, then deletes it.
    await draftPrefab(dataDir, token, 'Drafted spare');
    await openLibrary(window);
    const drafts = library(window).getByTestId('crew-library-drafts');
    await expect(drafts.getByTestId('prefab-draft-card')).toContainText('Drafted by');
    await drafts.getByTestId('prefab-draft-card-review').click();
    await expect(name).toHaveValue('Drafted spare');
    await note.getByTestId('prefab-draft-discard').click();
    await note.getByTestId('prefab-draft-discard-yes').click();
    await expect(board).toBeHidden();
    await expect.poll(() => window.evaluate(async () => (await globalThis.window.agentBoard.orchestrators.drafts()).drafts.length)).toBe(0);
    expect((await prefabs(window)).some((prefab) => prefab.name === 'Drafted spare')).toBe(false);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});
