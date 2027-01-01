import { expect } from '@playwright/test';
import { agents, launch, listFinishedTurns, minimiseWindow, sessionWindow, spawnAgent, tile, tileAction, TURN_MS, windowKey, zoneNamed } from './agent-helpers.ts';
import { test, browseForZone, pickFolderNext, placeWithTool, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';
import { nodeRect, settledBox } from './board-helpers.ts';
import { addRepoZone, huddlesOpenAs, startAgent } from './huddle-helpers.ts';

test("a double-click opens the agent's pop-up over the dimmed board; Esc, – and a click on the board each go back to its tile; pinned expanded, it comes back pinned", async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  // The app's own default, the pop-up, rather than the session window the other specs keep.
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  await listFinishedTurns(window);
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(window.locator('.board[data-click-opens]')).toHaveAttribute('data-click-opens', 'popup');
    const popup = window.getByTestId('agent-popup');
    const agentTile = tile(window).filter({ hasText: 'Pick a database' });

    // Its header and its session, over the whole board, dimmed, with the pop-up centred on it and the keys its own; no
    // session window opens, and nothing on the board moves.
    await agentTile.dblclick();
    await expect(popup).toBeVisible();
    await expect(popup.locator('.session-window-head')).toContainText('Pick a database');
    for (const name of ['Expand', 'Pop out', 'More', 'Back to its tile']) await expect(popup.getByRole('button', { name, exact: true })).toBeVisible();
    await expect(window.getByTestId('session-window')).toHaveCount(0);
    await expect(window.getByTestId('expanded-tile')).toHaveCount(0);
    // One agent alone, with no second tab open, has no row of tabs.
    await expect(popup.getByTestId('agent-popup-tabs')).toHaveCount(0);
    const scrim = window.getByTestId('agent-popup-scrim');
    await expect(scrim).toHaveCSS('position', 'absolute');
    const board = (await window.locator('.board').boundingBox())!;
    const dimmed = (await scrim.boundingBox())!;
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(dimmed[side] - board[side])).toBeLessThan(2);
    const box = (await popup.boundingBox())!;
    // Centred in the room its margins leave: on macOS the top one clears the traffic lights.
    const pad = await scrim.evaluate((el) => ({ top: parseFloat(getComputedStyle(el).paddingTop), bottom: parseFloat(getComputedStyle(el).paddingBottom) }));
    expect(Math.abs(box.x + box.width / 2 - (board.x + board.width / 2))).toBeLessThan(2);
    expect(Math.abs(box.y + box.height / 2 - (board.y + pad.top + (board.height - pad.top - pad.bottom) / 2))).toBeLessThan(2);
    expect(await popup.evaluate((element) => element.contains(document.activeElement))).toBe(true);

    // The board's controls have faded, and a sign says who needs you, clear of the pop-up, or not at all with no room above it.
    const controls = ['board-menu', 'inbox-count', 'master-button'].map((id) => window.getByTestId(id));
    controls.push(window.getByRole('toolbar', { name: 'Create' }));
    for (const control of controls) await expect(control).toBeHidden();
    const sign = window.getByTestId('needs-you-sign');
    await expect(sign).toHaveText('1 needs you', { timeout: TURN_MS });
    if (pad.top > pad.bottom) {
      await expect(sign).toBeVisible();
      const said = (await sign.boundingBox())!;
      expect(said.y + said.height).toBeLessThan(box.y);
    } else await expect(sign).toBeHidden();

    // Esc from its header goes back to the tile, selected, and the controls are back.
    await popup.locator('.session-window-head-fill').click();
    await window.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    for (const control of controls) await expect(control).toBeVisible();
    await expect(sign).toHaveCount(0);
    await expect(window.locator('.react-flow__node.selected')).toContainText('Pick a database');

    // So does –.
    await agentTile.dblclick();
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toHaveCount(0);

    // And a click on the dimmed board, which reaches nothing under it. On a board this size the pop-up fills it less the
    // margin, whose corners resize it: the click goes halfway down the left side, outside the edge's strip.
    await agentTile.dblclick();
    await scrim.click({ position: { x: 3, y: Math.round(dimmed.height / 2) } });
    await expect(popup).toHaveCount(0);
    await expect(tile(window)).toHaveCount(1);

    // Pinned expanded, a double-click on its header opens the pop-up too: the tile hands its session over, so it is
    // drawn once, and Esc gives the tile back, still pinned, where it was and at its size.
    const expanded = window.getByTestId('expanded-tile');
    await tileAction(agentTile, 'Keep open', 'Board');
    await expect(expanded).toHaveAttribute('data-pinned', 'true');
    await expect.poll(async () => (await agents(window))[0]!.pinnedExpanded).toBe(true);
    const expandedNode = window.locator('.react-flow__node').filter({ has: expanded });
    await settledBox(expandedNode);
    const at = await nodeRect(expandedNode);
    await expanded.locator('.session-window-head-fill').dblclick();
    await expect(popup).toBeVisible();
    await expect(expanded).toHaveCount(0);
    await popup.locator('.session-window-head-fill').click();
    await window.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(expanded).toHaveAttribute('data-pinned', 'true');
    expect((await agents(window))[0]!.pinnedExpanded).toBe(true);
    await expect.poll(() => nodeRect(expandedNode)).toEqual(at);

    // The dock, here with a shell's window put away, fades under the pop-up with the other controls, and comes back.
    const size = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await placeWithTool(window, 'New shell', { x: size.width - 160, y: size.height - 200 });
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await minimiseWindow(window);
    const docked = window.getByTestId('dock-item').first();
    await expect(docked).toBeVisible();
    await expanded.locator('.session-window-head-fill').dblclick();
    await expect(popup).toBeVisible();
    await expect(docked).toBeHidden();
    await popup.locator('.session-window-head-fill').click();
    await window.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(docked).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("split, the header's Expand all opens the calls of the chat on the side last used, and leaves the other's", async () => {
  const { repo, env } = scratch('markdown');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    await huddlesOpenAs(window, 'Card');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', huddleChat: true });
    const helper = await startAgent(window, { zoneId: zone.id, prompt: 'Find the TODOs', huddle: chat.sessionId, role: 'implementer' });
    await window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`).dblclick({ timeout: 30_000 });
    const popup = window.getByTestId('agent-popup');
    await popup.getByTestId('agent-popup-split').click();
    await window.getByRole('menuitem', { name: 'Another session beside' }).click();
    await window.getByRole('menu').last().getByRole('menuitem').first().click();
    const side = (key: string) => popup.locator(`[data-testid="session-tab-view"][data-tab="${key}"]`);
    const [left, right] = [side('own'), side(`session:agent:${helper.sessionId}`)];
    await expect(right).toBeVisible();
    const head = popup.locator('.agent-popup-head');
    await head.getByRole('group', { name: /^View/ }).getByRole('button', { name: 'Chat', exact: true }).click();
    for (const side of [left, right]) {
      await expect(side.getByTestId('chat-assistant').last()).toContainText('Found one TODO', { timeout: TURN_MS });
      await expect(side.getByTestId('chat-tool')).toHaveCount(0);
    }
    const tab = (sessionId: string) => popup.getByTestId('agent-popup-tabs').locator(`[data-testid="session-tab"][data-tab="${sessionId}"]`).getByRole('tab');

    await tab(helper.sessionId).click();
    await expect(right).toHaveAttribute('data-focused', 'true');
    await head.getByRole('button', { name: 'Expand all' }).click();
    await expect(right.getByTestId('chat-tool')).toHaveCount(4);
    await expect(left.getByTestId('chat-tool')).toHaveCount(0);
    await expect(head.getByRole('button', { name: 'Collapse all' })).toHaveCount(1);

    await tab(chat.sessionId).click();
    await expect(left).toHaveAttribute('data-focused', 'true');
    await expect(head.getByRole('button', { name: 'Collapse all' })).toHaveCount(0);
    await head.getByRole('button', { name: 'Expand all' }).click();
    await expect(left.getByTestId('chat-tool')).toHaveCount(4);
    await expect(right.getByTestId('chat-tool')).toHaveCount(4);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a huddle's pop-up has one row of tabs, its Board, its chat and a tab for its helper from the start; its sidebar lists its views, a click opening one or going to its tab; a click, ⌃Tab, ⌘1–9 and ⌘[ move along it, a drag reorders it and the order stays", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    // Its tile at rest as a card, so a double-click pops it up rather than finding it opened in place.
    await huddlesOpenAs(window, 'Card');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helper = await startAgent(window, { zoneId: zone.id, prompt: 'Build the watch settings', huddle: chat.sessionId, role: 'implementer' });
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });

    // It opens on its chat. The row: its Board, then the chat's tab with its pill, then its helper's, there from the start
    // with no ×, as in its tile expanded in place (which has no Board); + ends it.
    await card.dblclick();
    const popup = window.getByTestId('agent-popup');
    await expect(popup).toHaveAttribute('data-huddle', 'true');
    const tabs = popup.getByTestId('agent-popup-tabs').getByTestId('session-tab');
    const tab = (key: string) => popup.getByTestId('agent-popup-tabs').locator(`[data-testid="session-tab"][data-tab="${key}"]`);
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(0)).toHaveAttribute('data-tab', 'board');
    await expect(tabs.nth(1)).toHaveAttribute('data-tab', chat.sessionId);
    await expect(tabs.nth(1)).toContainText('chat');
    await expect(tabs.nth(1)).toHaveAttribute('data-active', 'true');
    await expect(tabs.nth(2)).toHaveAttribute('data-tab', helper.sessionId);
    await tab(helper.sessionId).getByRole('tab').click();
    await expect(popup.getByRole('button', { name: 'Close Build the watch settings' })).toHaveCount(0);
    await tab(chat.sessionId).getByRole('tab').click();
    // An agent's status, and since when, is its tab's tooltip.
    await expect(tab(helper.sessionId).getByRole('tab')).toHaveAttribute('title', /^Build the watch settings: .+ since \d\d:\d\d$/);
    await expect(popup.getByTestId('agent-popup-plus')).toBeVisible();
    // The tab that is on has its ⋯; one row of tabs, the session under it drawing no strip of its own: its one + is the
    // row's, and there is no Split.
    await expect(tab(chat.sessionId).getByTestId('agent-popup-tab-more')).toBeVisible();
    await expect(tab(helper.sessionId).getByTestId('agent-popup-tab-more')).toHaveCount(0);
    await expect(popup.locator('.session-tabs-list')).toHaveCount(1);
    await expect(popup.getByRole('button', { name: 'New tab' })).toHaveCount(1);
    await expect(popup.locator('.session-tab-split')).toHaveCount(0);
    // The + opens what the strip's + did (shells, a page), the views, or one beside.
    await popup.getByTestId('agent-popup-plus').click();
    for (const name of [/^New shell/, /^Run a script/, /^Web page…/, /^Open a view/, /^Open beside/, /^More/]) await expect(window.getByRole('menuitem', { name })).toBeVisible();
    await window.keyboard.press('Escape');
    await expect(window.getByRole('menuitem', { name: /New shell/ })).toHaveCount(0);
    await expect(popup).toBeVisible();
    // ⇧↵ opens the row picked, New shell, in a pane beside the chat with a strip of its own; closing its tab there leaves the chat alone again.
    const panesInPopup = (count: number) => popup.locator(`[data-testid="window-panes"][data-panes="${count}"]`);
    await popup.getByTestId('agent-popup-plus').click();
    await window.keyboard.press('Shift+Enter');
    await expect(panesInPopup(2)).toHaveCount(1);
    await popup.getByTestId('window-pane').last().getByRole('button', { name: /^Close / }).click();
    await window.getByRole('alertdialog', { name: 'Close tab?' }).getByRole('button', { name: 'Close tab' }).click();
    await expect(panesInPopup(2)).toHaveCount(0);
    await expect(tabs).toHaveCount(3);
    // The header's split icon opens one there too, as New shell beside.
    await popup.getByTestId('agent-popup-split').click();
    await window.getByRole('menuitem', { name: /^New shell beside/ }).click();
    await expect(panesInPopup(2)).toHaveCount(1);
    await popup.getByTestId('window-pane').last().getByRole('button', { name: /^Close / }).click();
    await window.getByRole('alertdialog', { name: 'Close tab?' }).getByRole('button', { name: 'Close tab' }).click();
    await expect(panesInPopup(2)).toHaveCount(0);
    await expect(tabs).toHaveCount(3);

    // Open beside splits it: the helper on the right, the chat staying left; the window grows to its margin in from the
    // board's edges (16px, the top one on macOS clear of the traffic lights), each side with a strip of its own under the
    // row, both agents' tabs marked in it, and the header's split button pressed.
    const popupBoard = (await window.locator('.board').boundingBox())!;
    const padTop = await window.getByTestId('agent-popup-scrim').evaluate((el) => parseFloat(getComputedStyle(el).paddingTop));
    const before = (await popup.boundingBox())!;
    await popup.getByTestId('agent-popup-plus').click();
    await window.getByRole('menuitem', { name: /^Open beside/ }).click();
    await window.getByRole('menu').last().getByRole('menuitem').first().click();
    await expect(panesInPopup(2)).toHaveCount(1);
    await expect(popup).toHaveAttribute('data-split', 'true');
    await expect(async () => {
      const grown = (await popup.boundingBox())!;
      expect(Math.abs(grown.x - popupBoard.x - 16)).toBeLessThan(2);
      expect(Math.abs(grown.y - popupBoard.y - padTop)).toBeLessThan(2);
      expect(Math.abs(grown.width - (popupBoard.width - 32))).toBeLessThan(2);
    }).toPass();
    // The side opened has the keyboard.
    const [left, right] = [popup.getByTestId('window-pane').first(), popup.getByTestId('window-pane').last()];
    await expect(right).toHaveAttribute('data-focused', 'true');
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(tab(chat.sessionId)).toHaveAttribute('data-beside', 'true');
    await expect(popup.locator('.session-tabs-list')).toHaveCount(3);
    await expect(popup.getByTestId('window-divider')).toHaveCount(1);
    const splitButton = popup.getByTestId('agent-popup-split');
    await expect(splitButton).toHaveAttribute('aria-pressed', 'true');
    // A click on an agent's tab focuses its side; the helper's ⋯ has Close this side, back to the chat alone at its own size.
    await tab(chat.sessionId).getByRole('tab').click();
    await expect(left).toHaveAttribute('data-focused', 'true');
    await tab(helper.sessionId).getByRole('tab').click();
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(right).toHaveAttribute('data-focused', 'true');
    await tab(helper.sessionId).getByTestId('agent-popup-tab-more').click();
    await window.getByRole('menuitem', { name: /^Close this side/ }).click();
    await expect(panesInPopup(1)).toHaveCount(1);
    await expect(async () => {
      const back = (await popup.boundingBox())!;
      expect(Math.abs(back.width - before.width)).toBeLessThan(2);
      expect(Math.abs(back.height - before.height)).toBeLessThan(2);
    }).toPass();
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    // Split again from a right-click on the helper's tab, then the row's keys move the focus and never end the split.
    await expect(splitButton).toHaveAttribute('aria-pressed', 'false');
    await tab(helper.sessionId).getByRole('tab').click({ button: 'right' });
    await window.getByRole('menuitem', { name: /^Open beside(?!…)/ }).click();
    await expect(panesInPopup(2)).toHaveCount(1);
    await tab(chat.sessionId).getByRole('tab').focus();
    await window.keyboard.press('Meta+3');
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(right).toHaveAttribute('data-focused', 'true');
    await window.keyboard.press('Meta+2');
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(left).toHaveAttribute('data-focused', 'true');
    // The Board's tab covers both sides; the helper's goes back to them, with the keyboard.
    await tab('board').getByRole('tab').click();
    await expect(tab('board')).toHaveAttribute('data-active', 'true');
    await tab(helper.sessionId).getByRole('tab').click();
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(right).toHaveAttribute('data-focused', 'true');
    // The pressed button ends it.
    await splitButton.click();
    await expect(panesInPopup(1)).toHaveCount(1);
    // The helper's tab dragged to the right edge lights that half, each half saying what it will have; let go, it splits there.
    const body = (await popup.getByTestId('window-panes').boundingBox())!;
    const from = (await tab(helper.sessionId).boundingBox())!;
    await window.mouse.move(from.x + 20, from.y + from.height / 2);
    await window.mouse.down();
    await window.mouse.move(body.x + body.width - 20, body.y + body.height / 2, { steps: 16 });
    const drop = popup.getByTestId('window-pane-drop');
    await expect(drop).toHaveAttribute('data-zone', 'right');
    await expect(drop.locator('.window-pane-drop-dropped')).toContainText('Build the watch settings');
    await expect(drop.locator('.window-pane-drop-stays')).toContainText('Watch settings for a zone');
    await expect(panesInPopup(1)).toHaveCount(1);
    await window.mouse.up();
    await expect(panesInPopup(2)).toHaveCount(1);
    await expect(right).toHaveAttribute('data-focused', 'true');
    // Let go on the dimmed board, the helper's tab goes back to its side: only a shell's or a simulator's is a tile there.
    const dim = window.getByTestId('agent-popup-scrim');
    const [side, around] = [(await tab(helper.sessionId).boundingBox())!, (await dim.boundingBox())!];
    await window.mouse.move(side.x + 20, side.y + side.height / 2);
    await window.mouse.down();
    await window.mouse.move(around.x + 4, around.y + around.height / 2, { steps: 16 });
    await expect(dim).not.toHaveAttribute('data-gives-way', 'true');
    await window.mouse.up();
    await expect(panesInPopup(2)).toHaveCount(1);
    await expect(tile(window)).toHaveCount(1);
    // × closes the whole pop-up, and it opens again split as it was left, at its split size.
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toHaveCount(0);
    await card.dblclick();
    await expect(popup).toBeVisible();
    await expect(panesInPopup(2)).toHaveCount(1);
    await expect(popup).toHaveAttribute('data-split', 'true');
    await expect.poll(async () => Math.abs((await popup.boundingBox())!.width - (popupBoard.width - 32))).toBeLessThan(2);
    // So does Esc; ended, it stays ended.
    await popup.locator('.agent-popup-head .session-window-head-fill').click();
    await window.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await card.dblclick();
    await expect(panesInPopup(2)).toHaveCount(1);
    await splitButton.click();
    await expect(panesInPopup(1)).toHaveCount(1);
    await expect(popup).not.toHaveAttribute('data-split', 'true');
    // Its one Chat | Terminal switch, for every agent in it, is in the header.
    await expect(popup.locator('.agent-popup-head').getByRole('group', { name: 'View of every agent in this pop-up' })).toBeVisible();
    // Its helper stays off the board.
    await expect(tile(window)).toHaveCount(1);

    // Its sidebar's views never offer the Board, a tab that is always there.
    await expect(popup.locator('[data-testid="agent-shelves-view"][data-view="board"]')).toHaveCount(0);
    await tab('board').getByRole('tab').click();
    await expect(tab('board')).toHaveAttribute('data-active', 'true');
    await expect(tabs).toHaveCount(3);
    // The sidebar stays beside the Board, the chat's terminal kept under it, out of view.
    await expect(popup.getByTestId('session-window-cover')).toBeVisible();
    await expect(popup.locator('.session-window-main')).toBeHidden();
    await tab(chat.sessionId).getByRole('tab').click();
    await expect(popup.getByTestId('session-window-cover')).toHaveCount(0);

    // A click on the helper's tab shows the helper, the chat's underlined as the one it came from; ⌘[ goes back to it.
    // The row holds still: the ⋯ moves to the helper's tab in room each tab keeps for it.
    // Within a pixel: a tab's character changes its pose, by a fraction of a pixel, as it turns on; a shift is a slot's width.
    const plusAt = async () => (await popup.getByTestId('agent-popup-plus').boundingBox())?.x ?? Number.NaN;
    const heldStill = (before: number, after: number) => expect(Math.abs(after - before)).toBeLessThan(1);
    // Measured once the row, just opened again, has settled: two reads a frame apart agree.
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    await expect
      .poll(async () => {
        const first = await plusAt();
        await window.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        return Math.abs((await plusAt()) - first);
      })
      .toBeLessThan(0.5);
    const plusBefore = await plusAt();
    await tab(helper.sessionId).getByRole('tab').click();
    heldStill(plusBefore, await plusAt());
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(tab(chat.sessionId)).toHaveAttribute('data-from', 'true');
    await window.keyboard.press('Meta+BracketLeft');
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(tab(helper.sessionId)).toHaveAttribute('data-from', 'true');

    // ⌃Tab one on, round to the start; ⌃⇧Tab one back; ⌘1 the first.
    await window.keyboard.press('Control+Tab');
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    await window.keyboard.press('Control+Tab');
    await expect(tab('board')).toHaveAttribute('data-active', 'true');
    await window.keyboard.press('Control+Shift+Tab');
    await expect(tab(helper.sessionId)).toHaveAttribute('data-active', 'true');
    // ⌘1 from the helper's terminal too, whose panes have ⌘1–9 of their own.
    await window.keyboard.press('Meta+1');
    await expect(tab('board')).toHaveAttribute('data-active', 'true');

    // The Board shows the huddle's board in the pop-up, with no breadcrumb of its own, and has no ×: it never closes.
    await expect(popup.getByTestId('huddle-board')).toHaveAttribute('data-in-pop-up', 'true');
    await expect(tab('board').getByRole('button', { name: 'Close Board' })).toHaveCount(0);
    // From the Board to the chat, the row holds still too.
    const plusOnBoard = await plusAt();
    await tab(chat.sessionId).getByRole('tab').click();
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    heldStill(plusOnBoard, await plusAt());

    // A drag puts the helper's tab before the chat's; closed and opened again, the row keeps that order, on its chat.
    await tab(helper.sessionId).dragTo(tab(chat.sessionId), { targetPosition: { x: 4, y: 8 } });
    await expect(tabs.nth(1)).toHaveAttribute('data-tab', helper.sessionId);
    await expect(tabs.nth(2)).toHaveAttribute('data-tab', chat.sessionId);
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await card.dblclick();
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    await expect(tabs.nth(1)).toHaveAttribute('data-tab', helper.sessionId);

    // Too narrow for the row, the tabs fold into "+n" from the right; the tab that is on stays, and none is clipped.
    const strip = popup.getByTestId('agent-popup-tabs');
    // Room for the chat's tab, +, and "+n", but not the Board's or the helper's tab beside them.
    const chatWidth = (await tab(chat.sessionId).boundingBox())?.width ?? 0;
    await strip.evaluate((element, width) => (element.style.width = `${width}px`), Math.round(chatWidth + 110));
    await expect(popup.getByTestId('agent-popup-more')).toHaveText(/^\+2/);
    await expect(tab(chat.sessionId)).toBeVisible();
    expect(await strip.locator('.session-tabs-list').evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
    await strip.evaluate((element) => (element.style.width = ''));
    await expect(popup.getByTestId('agent-popup-more')).toHaveCount(0);

    // ⌥-click opens the helper in its own window.
    await tab(helper.sessionId).getByRole('tab').click({ modifiers: ['Alt'] });
    await expect(sessionWindow(window)).toHaveAttribute('data-session-id', helper.sessionId);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("Answer on a huddle's tile opens its pop-up on the helper that asks", async () => {
  // Under this scenario the chat does its work and ends; the helper asks to run a command, and waits.
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const zone = await addRepoZone(window, repo);
    await huddlesOpenAs(window, 'Card');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helper = await startAgent(window, { zoneId: zone.id, prompt: 'Ask permission', huddle: chat.sessionId });
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });

    const answer = card.getByTestId('tile-act');
    await expect(answer).toHaveText('Answer', { timeout: 30_000 });
    await answer.click();
    const popup = window.getByTestId('agent-popup');
    const tabs = popup.getByTestId('agent-popup-tabs').getByTestId('session-tab');
    await expect(tabs.nth(2)).toHaveAttribute('data-tab', helper.sessionId);
    await expect(tabs.nth(2)).toHaveAttribute('data-active', 'true');
    await expect(tabs.nth(2)).toHaveAttribute('data-ask', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a narrow huddle pop-up whose helpers all ask folds them into \"+n\" with an ask dot, and its body stays in place", async () => {
  // Under this scenario each helper asks to run a command, and waits.
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    // Wide, so the Board, the chat and all three helpers fit in the row until the pop-up is made narrow.
    await window.setViewportSize({ width: 1800, height: 1000 });
    const zone = await addRepoZone(window, repo);
    await huddlesOpenAs(window, 'Card');
    const chat = await startAgent(window, { zoneId: zone.id, prompt: 'Watch settings for a zone', huddleChat: true });
    const helpers = [];
    for (let n = 0; n < 3; n++) helpers.push(await startAgent(window, { zoneId: zone.id, prompt: 'Ask permission', huddle: chat.sessionId }));
    const card = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('tile-act')).toHaveText('Answer', { timeout: 30_000 });
    await card.dblclick();
    const popup = window.getByTestId('agent-popup');
    const strip = popup.getByTestId('agent-popup-tabs');
    const tab = (key: string) => strip.locator(`[data-testid="session-tab"][data-tab="${key}"]`);
    // Every tab the row has: those shown, and those folded into "+n".
    const reachable = async () => {
      const [more] = await popup.getByTestId('agent-popup-more').allTextContents();
      return (await strip.getByTestId('session-tab').count()) + Number(/\+(\d+)/.exec(more ?? '')?.[1] ?? 0);
    };
    // Every helper has a tab from the start, beside the Board and the chat, the chat's the one on.
    await expect.poll(reachable).toBe(2 + helpers.length);
    await expect(tab(chat.sessionId)).toHaveAttribute('data-active', 'true');
    for (const helper of helpers) await expect(tab(helper.sessionId)).toHaveAttribute('data-ask', 'true', { timeout: 30_000 });
    const shownTabs = () => strip.getByTestId('session-tab').evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset.tab));
    // The helpers in the row's order.
    const ids = new Set(helpers.map((helper) => helper.sessionId));
    const inRow = (await shownTabs()).filter((key) => key !== undefined && ids.has(key));
    expect(inRow).toHaveLength(helpers.length);

    // Narrow: the asking tabs fold too, the last first, and "+n" says one of them asks.
    await popup.evaluate((element) => (element.style.width = '420px'));
    const last = tab(inRow.at(-1)!);
    await expect(last).toHaveCount(0);
    const shownNow = await shownTabs();
    // Fewer helpers show than there are, so the test can't pass at a width where nothing folds.
    expect(inRow.filter((key) => shownNow.includes(key)).length).toBeLessThan(helpers.length);
    const more = popup.getByTestId('agent-popup-more');
    await expect(more).toHaveAttribute('data-ask', 'true');
    await expect(more.getByTestId('agent-popup-more-ask')).toBeVisible();

    // Picked from "+n" while narrow, the way a user reaches it: it shows, on, and the other asking tabs fold in its place.
    await more.click();
    const listed = window.getByRole('menuitem');
    await expect(listed.filter({ hasText: 'asks' }).first()).toBeVisible();
    // Folded in the row's order: the last helper is the last entry.
    await listed.last().click();
    await expect(last).toHaveAttribute('data-active', 'true');
    await expect(last).toBeVisible();
    await expect(more).toHaveAttribute('data-ask', 'true');
    await expect(more.getByTestId('agent-popup-more-ask')).toBeVisible();

    // Nothing round the row scrolled to show it, and nothing in the row reaches past the pop-up: the body keeps its place.
    const scrolled = () =>
      last.evaluate((tab) => {
        const list = tab.closest('.session-tabs-list');
        let sum = 0;
        for (let box = list?.parentElement; box; box = box.parentElement) sum += box.scrollLeft + box.scrollTop;
        return sum + document.documentElement.scrollLeft;
      });
    await expect.poll(scrolled).toBe(0);
    const [inPopUp, rowFits] = await popup.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const row = element.querySelector('.session-tabs')!.getBoundingClientRect();
      const body = element.querySelector('.session-window-body')!.getBoundingClientRect();
      return [body.left >= box.left - 1 && body.right <= box.right + 1, row.right <= box.right + 1];
    });
    expect(inPopUp).toBe(true);
    expect(rowFits).toBe(true);

    // Every tab is reachable: shown in the row, or listed under "+n" (the Board, the chat and every helper at least).
    const shown = await shownTabs();
    const count = Number(/\+(\d+)/.exec((await more.textContent()) ?? '')?.[1]);
    expect(shown.length + count).toBeGreaterThanOrEqual(2 + helpers.length);
    await more.click();
    await expect(listed).toHaveCount(count);
    await window.keyboard.press('Escape');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('on a wide board the pop-up stops at 1600px, centred; the header button fills the board and the choice is kept; a narrow board has no button', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  // Zoomed out, the board's CSS pixels outnumber the screen's: a 1280px window at 0.35 is a board some 3600px wide.
  const zoom = (factor: number) => app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setZoomFactor(f)), factor);
  const ACT = { timeout: 10_000 };
  test.setTimeout(120_000);
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    const popup = window.getByTestId('agent-popup');
    const fill = popup.getByTestId('agent-popup-fill');
    const agentTile = tile(window).filter({ hasText: 'Pick a database' });
    const width = async () => Math.round((await popup.boundingBox(ACT))?.width ?? 0);
    await test.step('a 1280px window: no cap, no button', async () => {
      await agentTile.dblclick(ACT);
      await expect(popup).toBeVisible();
      await expect(fill).toHaveCount(0);
    });

    await test.step('a wide board: 1600 wide, centred, as tall as the board less its margin', async () => {
      await zoom(0.35);
      await expect(fill).toBeVisible();
      await expect(fill).toHaveAttribute('aria-pressed', 'false');
      await expect.poll(width).toBe(1600);
      const board = (await window.locator('.board').boundingBox(ACT))!;
      const capped = (await popup.boundingBox(ACT))!;
      expect(board.width).toBeGreaterThan(1632);
      expect(Math.abs(capped.x + capped.width / 2 - (board.x + board.width / 2))).toBeLessThan(2);
      // Less its margins: on macOS the top one clears the traffic lights.
      const pad = await window.getByTestId('agent-popup-scrim').evaluate((el) => parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom));
      expect(Math.abs(capped.height - (board.height - pad))).toBeLessThan(2);
    });

    await test.step('pressed, it fills the board, the button in the accent', async () => {
      await fill.click(ACT);
      await expect(fill).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(width).toBeGreaterThan(1700);
    });

    await test.step('a narrow board again: the button goes; the next pop-up, on a wide board, opens filled', async () => {
      await zoom(1);
      await expect(fill).toHaveCount(0);
      await window.keyboard.press('Escape');
      await expect(popup).toHaveCount(0);
      await agentTile.dblclick(ACT);
      await expect(popup).toBeVisible();
      await zoom(0.35);
      await expect(fill).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(width).toBeGreaterThan(1700);
      await fill.click(ACT);
      await expect.poll(width).toBe(1600);
    });
  } finally {
    await zoom(1).catch(() => {});
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("on a laptop-size board the pop-up opens as wide as the board less its margin, and its side edges drag out to the board's edges", async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    // A 1512 x 982 MacBook's screen, less its menu bar and the window's title bar: wider than 16:10, so the 16:10 fit
    // would leave board either side.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1512, 900));
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    const popup = window.getByTestId('agent-popup');
    await tile(window).filter({ hasText: 'Pick a database' }).dblclick();
    await expect(popup).toBeVisible();
    const board = (await window.locator('.board').boundingBox())!;
    expect(board.width / board.height).toBeGreaterThan(16 / 10);
    // Opens as wide as the board less the margin each side, as tall as the room lets it be.
    await expect.poll(async () => Math.round((await popup.boundingBox())?.width ?? 0)).toBe(Math.round(board.width - 32));
    // Narrowed from its side edge, then dragged back out past the board's edge: it stops at the margin.
    const edge = window.getByTestId('agent-popup-edge-e');
    const drag = async (dx: number) => {
      const at = (await edge.boundingBox())!;
      await window.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await window.mouse.down();
      await window.mouse.move(at.x + at.width / 2 + dx / 2, at.y + at.height / 2, { steps: 4 });
      await window.mouse.move(at.x + at.width / 2 + dx, at.y + at.height / 2, { steps: 4 });
      await window.mouse.up();
    };
    await drag(-200);
    await expect.poll(async () => Math.round((await popup.boundingBox())?.width ?? 0)).toBeLessThan(Math.round(board.width - 300));
    await drag(600);
    await expect.poll(async () => Math.round((await popup.boundingBox())?.width ?? 0)).toBe(Math.round(board.width - 32));
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("a notification's click opens the agent's pop-up; ⌘K on the board pops it up on ⇧↵, ↵ only moving the view, and ⌘K in the pop-up switches it at its size", async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Write the handover', { name: 'Alpha' });
    await spawnAgent(window, 'monorepo', 'Flag: PR #12 is ready for review.', { name: 'Bravo' });
    const popup = window.getByTestId('agent-popup');
    const spotlight = window.getByTestId('spotlight');
    const pick = async (name: string, key: string) => {
      await window.keyboard.press(windowKey('k'));
      await spotlight.getByRole('combobox').fill(name);
      await expect(spotlight.getByTestId('spotlight-row').first()).toContainText(name);
      await window.keyboard.press(key);
      await expect(spotlight).toBeHidden();
    };

    // The notification opens Bravo's pop-up, never its session window.
    await expect.poll(() => app.evaluate(() => (globalThis.agentBoardNotifications ?? []).length)).toBe(1);
    await app.evaluate(() => globalThis.agentBoardNotifications![0]!.click());
    await expect(popup.locator('.session-window-head')).toContainText('Bravo');
    await expect(sessionWindow(window)).toHaveCount(0);
    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toHaveCount(0);

    // ⌘K on the board: ↵ only moves the view to Alpha's tile and selects it; ⇧↵ opens it as a double-click does, and so does ⌘↵.
    await pick('Alpha', 'Enter');
    await expect(window.locator('.react-flow__node.selected')).toContainText('Alpha');
    await expect(popup).toHaveCount(0);
    await expect(sessionWindow(window)).toHaveCount(0);
    await pick('Alpha', 'Shift+Enter');
    await expect(popup.locator('.session-window-head')).toContainText('Alpha');
    await expect(sessionWindow(window)).toHaveCount(0);

    // Reached again from the board behind it, the pop-up is the same one, not opened anew, and takes the keys back.
    await popup.evaluate((element) => {
      element.dataset.sameOne = 'yes';
      (document.activeElement as HTMLElement | null)?.blur();
    });
    const hasKeys = () => popup.evaluate((element) => element.contains(document.activeElement));
    expect(await hasKeys()).toBe(false);
    await pick('Alpha', process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await expect.poll(hasKeys).toBe(true);
    await expect(popup).toHaveAttribute('data-same-one', 'yes');

    // ⌘K in the pop-up switches it to Bravo, at the size it had.
    const size = await settledBox(popup);
    await pick('Bravo', 'Enter');
    await expect(popup.locator('.session-window-head')).toContainText('Bravo');
    // The board goes to Bravo's tile behind the pop-up, which keeps the keys.
    await expect(window.locator('.react-flow__node.selected')).toContainText('Bravo');
    await expect.poll(hasKeys).toBe(true);
    const switched = await settledBox(popup);
    expect(Math.abs(switched.width - size.width)).toBeLessThan(2);
    expect(Math.abs(switched.height - size.height)).toBeLessThan(2);
    await expect(sessionWindow(window)).toHaveCount(0);

    // An agent with a minimised window is viewed in that window, not the pop-up, which closes.
    await window.evaluate(async () => {
      const alpha = (await globalThis.window.agentBoard.agents.list()).find((agent) => agent.name === 'Alpha')!;
      await globalThis.window.agentBoard.view.set('windows', [{ kind: 'session', id: alpha.sessionId, title: 'Alpha', placement: 'docked' }]);
    });
    await window.reload();
    await expect(window.getByTestId('dock-item')).toHaveCount(1);
    await pick('Bravo', 'Shift+Enter');
    await expect(popup.locator('.session-window-head')).toContainText('Bravo');
    await pick('Alpha', 'Enter');
    await expect(popup).toHaveCount(0);
    await expect(sessionWindow(window).getByRole('heading')).toHaveText('Alpha');
    await expect(window.locator('.react-flow__node.selected')).toContainText('Alpha');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('New agent starts a huddle as it first opens, named from its task, and Plain agent a plain tile; the toolbar’s + starts a huddle all the same', async () => {
  const { repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, env);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const huddles = window.locator('[data-huddle]');
    await spawnAgent(window, 'monorepo', 'Pick a database for the cache', { huddle: true });
    await expect(huddles).toHaveCount(1, { timeout: 30_000 });
    await expect(huddles).toContainText('Pick a database for the cache');
    await spawnAgent(window, 'monorepo', 'Write the handover');
    await expect(tile(window).filter({ hasText: 'Write the handover' })).toBeVisible();
    await expect(huddles).toHaveCount(1);
    const first = await huddles.getAttribute('data-session-id');

    // Every agent or start tile ever drawn without the huddle's mark, from here on: a new huddle must never be one, not
    // even before its agent is made, while it starts or before its first message.
    await window.evaluate(() => {
      const plain = new Set<string>();
      Object.assign(globalThis, { plainTiles: plain });
      const look = () =>
        document.querySelectorAll<HTMLElement>(':is([data-testid="agent-tile"], [data-testid="start-tile"]):not([data-huddle])').forEach((each) => plain.add(each.dataset.sessionId ?? ''));
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-huddle'] });
    });
    // The toolbar's + put down in the zone starts at once, with no sheet and no task: a huddle, whatever the sheet last
    // started.
    const zone = (await zoneNamed(window, 'monorepo').boundingBox())!;
    await window.getByRole('toolbar', { name: 'Create' }).getByRole('button', { name: 'New agent' }).click();
    const overlay = window.getByTestId('board-tool');
    const board = (await overlay.boundingBox())!;
    await overlay.click({ position: { x: zone.x - board.x + zone.width - 200, y: zone.y - board.y + zone.height - 160 } });
    await expect(window.getByRole('dialog', { name: 'New agent' })).toHaveCount(0);
    await expect(huddles).toHaveCount(2, { timeout: 30_000 });
    const made = (await huddles.evaluateAll((all) => all.map((each) => (each as HTMLElement).dataset.sessionId))).find((id) => id !== first)!;
    await expect(huddles.and(window.locator(`[data-session-id="${made}"]`))).toContainText(/huddle-\d/);
    // Its start tile, then its agent's tile while the harness starts, then once it has: a huddle's tile at each.
    await expect(window.locator(`[data-testid="agent-tile"][data-session-id="${made}"][data-huddle]:not([data-start])`)).toBeVisible({ timeout: 30_000 });
    expect(await window.evaluate((id) => (globalThis as unknown as { plainTiles: Set<string> }).plainTiles.has(id), made)).toBe(false);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
