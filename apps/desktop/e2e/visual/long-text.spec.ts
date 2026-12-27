import { expect, type Page } from '@playwright/test';
import { test, removeDataDir, tempDataDir } from '../launch.ts';
import { ignorePointer, pinFonts, settle } from '../render.ts';
import { SHOT, needsBaselines, THEMES, launchGallery } from './shared.ts';

test.use({ viewport: null });

/**
 * What in each box of the long-text gallery breaks the long-text rules:
 * - Shows past the box's edge: each element's rect, cut by the ancestors that clip it, against the box's. Text that runs
 *   out of its box, or pushes a neighbour out, shows here. A subagent perched on its tile stands over the tile's edge on
 *   purpose, and an icon's drawing is not text: neither counts.
 * - Scrolls sideways.
 * - A line of text cut short with no ellipsis, or with one but nothing that shows it whole on hover (a title or a label
 *   on it or round it). An inline run cut by the line it sits in has that line's ellipsis.
 * - Text that paints past the box, though its element fits, and a line of text cut through: more than a little of it
 *   hidden, but not all (a line clamped away whole is fine). A line cut by what scrolls up and down is one scroll away,
 *   and a shape is a drawing its maker sizes: its text stops at its outline, and its editor shows it whole.
 * - In a panel, anything out of sight below: the panel's box is as tall as all it shows, so nothing in it may scroll up
 *   and down with more than it shows, the box included.
 * - What a tile says (its text, and the command it runs) drawn over its footer.
 * - A tile's footer pushed down out of its place, into the space under it.
 * - A tile that hides why it needs you (what it asks, its flag, its notice, a row with buttons), with no question's chip
 *   to ask for it, or that cuts a button beside it.
 * Text kept for screen readers is hidden on purpose, and so is a tile's plain status where not one line of it fits.
 */
/** What scrolls sideways by design: a strip of the zones, as many as there are. What it cuts is a scroll away. */
const SIDEWAYS = '.zone-jump-track';

function spills(window: Page) {
  return window.getByTestId('long-text-gallery').evaluate((gallery, SIDEWAYS) => {
    const found: string[] = [];
    for (const box of gallery.querySelectorAll<HTMLElement>('[data-testid="long-text-box"]')) {
      const edge = box.getBoundingClientRect();
      const named = (each: Element) => `${box.firstElementChild?.getAttribute('class') ?? ''} > ${each.tagName.toLowerCase()}.${each.getAttribute('class') ?? ''}`;
      if (box.matches('.long-text-panel')) {
        for (const each of [box, ...box.querySelectorAll<HTMLElement>('*')]) {
          if (each.scrollHeight > each.clientHeight + 1 && each.clientHeight > 0 && (each === box || ['auto', 'scroll'].includes(getComputedStyle(each).overflowY))) {
            if (each !== box && each.closest('.visually-hidden') !== null) continue;
            found.push(`${named(each)}: ${each.scrollHeight - each.clientHeight}px out of sight below`);
          }
        }
      }
      const footer = box.querySelector('.hybrid-tile-footer')?.getBoundingClientRect();
      for (const part of footer === undefined ? [] : box.querySelectorAll('.hybrid-tile-said-text > *')) {
        const { height, bottom } = part.getBoundingClientRect();
        if (height > 0 && getComputedStyle(part).visibility !== 'hidden' && bottom > footer!.top + 0.5) found.push(`${named(part)}: ${Math.round(bottom - footer!.top)}px over the footer`);
      }
      const tile = box.querySelector<HTMLElement>('.hybrid-tile-agent');
      const foot = tile?.querySelector<HTMLElement>(':scope > .hybrid-tile-footer');
      if (tile && foot) {
        const past = foot.offsetTop + foot.offsetHeight - (tile.clientHeight - parseFloat(getComputedStyle(tile).paddingBottom));
        if (past > 1) found.push(`${named(foot)}: pushed ${Math.round(past)}px down into the space under it`);
      }
      for (const reason of box.querySelectorAll('.hybrid-tile-body:not(.hybrid-tile-description, .hybrid-tile-now)')) {
        if (getComputedStyle(reason).visibility === 'hidden' && box.querySelector('.quick-ask-row') === null) found.push(`${named(reason)}: hidden, though it is why the tile needs you`);
      }
      for (const button of box.querySelectorAll('.hybrid-tile-body button')) {
        const [whole, row] = [button.getBoundingClientRect(), button.closest('.hybrid-tile-body')!.getBoundingClientRect()];
        const cut = Math.max(row.top - whole.top, whole.bottom - row.bottom);
        if (cut > 0.5) found.push(`${named(button)}: ${cut.toFixed(1)}px of the button cut`);
      }
      for (const each of box.querySelectorAll('*')) {
        if (!(each instanceof HTMLElement) || each.closest('.subagent-perch, .visually-hidden')) continue;
        const rect = each.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const style = getComputedStyle(each);
        if (style.visibility === 'hidden') continue;
        if ((style.overflowX === 'auto' || style.overflowX === 'scroll') && each.scrollWidth > each.clientWidth + 1 && !each.matches(SIDEWAYS)) {
          const furthest = [...each.querySelectorAll('*')].reduce<Element | null>((most, one) => (most === null || one.getBoundingClientRect().right > most.getBoundingClientRect().right ? one : most), null);
          found.push(`${named(each)}: scrolls sideways${furthest === null ? '' : `, furthest ${named(furthest)}`}`);
        }
        // What shows of it: its rect cut by each ancestor that clips.
        const clipsBy: DOMRect[] = [];
        // What scrolls up and down: a line it cuts through is one scroll away.
        const scrollsBy: DOMRect[] = [];
        let clipper: CSSStyleDeclaration | null = null;
        let sideways = false;
        for (let up = each.parentElement; up && up !== box; up = up.parentElement) {
          const clips = getComputedStyle(up);
          if (clips.overflowX === 'visible' && clips.overflowY === 'visible' && clips.clipPath === 'none') continue;
          clipper ??= clips;
          clipsBy.push(up.getBoundingClientRect());
          if (clips.overflowY === 'auto' || clips.overflowY === 'scroll') scrollsBy.push(up.getBoundingClientRect());
          if (up.matches(SIDEWAYS)) sideways = true;
        }
        const shown = (from: DOMRect, by: DOMRect[]) => ({
          left: Math.max(from.left, ...by.map((clip) => clip.left)),
          right: Math.min(from.right, ...by.map((clip) => clip.right)),
          top: Math.max(from.top, ...by.map((clip) => clip.top)),
          bottom: Math.min(from.bottom, ...by.map((clip) => clip.bottom)),
        });
        const { left, right, top, bottom } = shown(rect, clipsBy);
        if (right <= left || bottom <= top) continue;
        const past = Math.max(edge.left - left, right - edge.right, edge.top - top, bottom - edge.bottom);
        if (past > 1) found.push(`${named(each)}: ${Math.round(past)}px`);
        // Its own text, line by line, as it paints (which can be past its rect), cut by what clips it, itself too.
        const ownTexts = [...each.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '');
        const textClips = style.overflowX === 'visible' && style.overflowY === 'visible' ? clipsBy : [rect, ...clipsBy];
        const lines = ownTexts.flatMap((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()];
        });
        let textPast = 0;
        let cutThrough = '';
        for (const line of lines) {
          const seen = shown(line, textClips);
          if (seen.right <= seen.left || seen.bottom <= seen.top) continue;
          textPast = Math.max(textPast, edge.left - seen.left, seen.right - edge.right, edge.top - seen.top, seen.bottom - edge.bottom);
          // Most of a line hidden, but not all of it: cut through the middle.
          const scrolled = each.closest('.shape-label') !== null || scrollsBy.some((by) => line.top < by.top - 1 || line.bottom > by.bottom + 1);
          if (!scrolled && seen.bottom - seen.top < line.height * 0.6) cutThrough = `${Math.round(seen.bottom - seen.top)} of ${Math.round(line.height)}px shown`;
        }
        if (textPast > 2) found.push(`${named(each)}: its text ${Math.round(textPast)}px`);
        if (cutThrough !== '') found.push(`${named(each)}: a line cut through, ${cutThrough}`);
        // A line of its own text, cut short: by itself (ending in an ellipsis, or not), or by an ancestor (never one).
        if (ownTexts.length === 0 || style.whiteSpace !== 'nowrap') continue;
        const cutAcross = left - rect.left > 1 || rect.right - right > 1;
        // An inline run in a line that ends in an ellipsis is cut by that line, which draws the ellipsis.
        const lineEllipsis = cutAcross && style.display === 'inline' && clipper?.textOverflow === 'ellipsis' && clipper.whiteSpace === 'nowrap';
        const cutBySelf = lineEllipsis || (style.overflowX !== 'visible' && each.scrollWidth > each.clientWidth + 1);
        const cutByAncestor = cutAcross && !lineEllipsis && !sideways;
        if (cutByAncestor || (cutBySelf && !lineEllipsis && style.textOverflow !== 'ellipsis')) found.push(`${named(each)}: cut short with no ellipsis`);
        else if (cutBySelf) {
          const hover = each.closest('[title]:not([title=""]), [aria-label]:not([aria-label=""])');
          if (hover === null || !box.contains(hover)) found.push(`${named(each)}: cut short with nothing to show it whole on hover`);
        }
      }
    }
    return found;
  }, SIDEWAYS);
}

/**
 * The long-text galleries: board items; the panels (an agent's sidebar, the inbox, the Captain's For you list, the zone bar); and
 * menus, ⌘K's rows, dialogs and Settings' controls.
 * The panels gallery is too tall for one shot under the release's 1 MB file limit, so each of its panels is shot alone:
 * `panels` of them, numbered in the gallery's order.
 */
const GALLERIES = [
  { hash: '#gallery-long-text', name: 'long-text-gallery', what: 'every board item', panels: 0 },
  { hash: '#gallery-long-text-panels', name: 'long-text-panels', what: 'every panel', panels: 8 },
  { hash: '#gallery-long-text-menus', name: 'long-text-menus', what: 'every menu and dialog', panels: 0 },
] as const;

/** A shot's baseline names: the whole gallery's, or one per panel. */
const shotsOf = (name: string, panels: number, rest: string): string[] =>
  panels === 0 ? [`${name}${rest}`] : Array.from({ length: panels }, (_, at) => `${name}-${at + 1}${rest}`);

// Very long text in every field: no text runs past its box, light and dark.
for (const { hash, name, what, panels } of GALLERIES) for (const { theme, suffix } of THEMES) {
  const shots = shotsOf(name, panels, suffix);
  test(`long text keeps to its box on ${what}, ${theme}`, async () => {
    needsBaselines(...shots);
    const dataDir = tempDataDir();
    const { app, window } = await launchGallery(dataDir, theme, undefined, hash);
    try {
      const gallery = window.getByTestId('long-text-gallery');
      await expect(gallery).toBeVisible();
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      expect.soft(await spills(window)).toEqual([]);
      if (panels === 0) {
        await expect.soft(gallery).toHaveScreenshot(`${shots[0]}.png`, SHOT);
      } else {
        const each = gallery.locator('.long-text-gallery-row > *');
        await expect(each).toHaveCount(panels);
        for (const [at, shot] of shots.entries()) await expect.soft(each.nth(at)).toHaveScreenshot(`${shot}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

test('a tile running a command or a workflow fits its lines once as it is resized or renamed, and ends the same way at the same size', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'light', undefined, '#gallery-long-text');
  try {
    await expect(window.getByTestId('long-text-gallery')).toBeVisible();
    await pinFonts(window);
    await settle(window);
    const { tiles, found } = await window.getByTestId('long-text-gallery').evaluate(async (gallery) => {
      const frames = async (count: number) => {
        for (let at = 0; at < count; at++) await new Promise(requestAnimationFrame);
      };
      const found: string[] = [];
      const boxes = [...gallery.querySelectorAll<HTMLElement>('[data-testid="long-text-box"]')].filter((box) => box.querySelector('[data-testid="tile-command"]') !== null);
      const resize = async (box: HTMLElement, at: number) => {
        const tile = box.querySelector<HTMLElement>('.hybrid-tile-agent')!;
        const name = box.querySelector('.hybrid-tile-name')!;
        const written = name.textContent;
        const looks = () => [...tile.querySelectorAll('.hybrid-tile-about, .hybrid-tile-name, .hybrid-tile-said-text > *, .hybrid-tile-footer')].map((part) => `${part.clientHeight}`).join(' ');
        const seen = new Map<string, string>();
        const step = async (what: string) => {
          await frames(3);
          // Settled: over the next frames nothing fits again.
          let again = 0;
          const fits = new MutationObserver((records) => (again += records.length));
          fits.observe(tile, { subtree: true, attributes: true, attributeFilter: ['data-no-when', 'data-short-name', 'data-no-about', 'data-no-branch', 'data-no-command', 'data-none-fits', 'data-tight'] });
          await frames(5);
          fits.disconnect();
          if (again > 0) found.push(`tile ${at}, ${what}: still fitting after it settled`);
          const footer = box.querySelector('.hybrid-tile-footer')!.getBoundingClientRect();
          for (const part of box.querySelectorAll('.quick-ask-row, [data-testid="tile-command"]')) {
            const over = part.getBoundingClientRect().bottom - footer.top;
            if (over > 0.5) found.push(`tile ${at}, ${what}: its ${part.className} is ${Math.round(over)}px over its footer`);
          }
          // Its footer keeps its place while the tile has anything left to give up.
          const foot = box.querySelector<HTMLElement>('.hybrid-tile-footer')!;
          const past = foot.offsetTop + foot.offsetHeight - (tile.clientHeight - parseFloat(getComputedStyle(tile).paddingBottom));
          const allGiven = ['data-no-when', 'data-short-name', 'data-no-about', 'data-no-branch', 'data-no-command'].every((each) => tile.hasAttribute(each));
          if (past > 1 && !allGiven) found.push(`tile ${at}, ${what}: its footer is pushed ${Math.round(past)}px down`);
          const now = looks();
          if (seen.has(what) && seen.get(what) !== now) found.push(`tile ${at}, ${what}: ${seen.get(what)} became ${now}`);
          seen.set(what, now);
        };
        const heights = [120, 128, 136, 144, 160, 200];
        for (const height of [...heights, ...heights.toReversed()]) {
          box.style.height = `${height}px`;
          await step(`${height}px tall`);
        }
        for (const text of ['Short', written, 'Short', written]) {
          name.textContent = text;
          await step(`named ${text === written ? 'in full' : text}`);
        }
        // Its command ends and another starts: the text takes the row's room, and gives it back.
        const row = box.querySelector('[data-testid="tile-command"]')!;
        const said = row.parentElement!;
        for (const height of [136, 200]) {
          box.style.height = `${height}px`;
          await step(`${height}px tall`);
          row.remove();
          await step(`${height}px tall with no row`);
          box.style.height = `${height + 40}px`;
          await frames(3);
          box.style.height = `${height}px`;
          await step(`${height}px tall with no row`);
          said.append(row);
          await step(`${height}px tall`);
        }
        // Its branch's line goes and comes back, which changes no other part's size by itself.
        const branch = tile.querySelector(':scope > .hybrid-tile-branch');
        if (branch !== null) {
          const after = branch.nextSibling;
          box.style.height = '136px';
          await step('136px tall');
          branch.remove();
          await step('136px tall with no branch');
          tile.insertBefore(branch, after);
          await step('136px tall');
        }
      };
      await Promise.all(boxes.map(resize));
      return { tiles: boxes.length, found };
    });
    expect(tiles).toBe(17);
    expect(found).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test('a ⌘K row keeps its mark, name, board, match count and pill on one line, and cuts a long board name before the name', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'light', undefined, '#gallery-long-text-menus');
  try {
    const rows = window.getByTestId('spotlight-row');
    await expect(rows.filter({ has: window.getByTestId('spotlight-board-chip') })).toHaveCount(4);
    await expect(rows.filter({ has: window.getByTestId('spotlight-hit-count') })).toHaveCount(2);
    await pinFonts(window);
    await settle(window);
    const measured = await rows.evaluateAll((all) =>
      all.map((row) => {
        const parts = [...row.children].map((part) => part.getBoundingClientRect());
        const pill = row.querySelector('.ui-pill-label');
        const chip = row.querySelector('.spotlight-board-chip');
        return {
          id: row.id,
          // Each part starts after the one before it ends, so none has dropped to a second line.
          oneLine: parts.every((part, at) => at === 0 || part.left >= parts[at - 1]!.right),
          pillWhole: pill === null || (pill.clientWidth > 0 && pill.scrollWidth <= pill.clientWidth),
          boardCut: chip === null || (chip.clientWidth > 0 && chip.scrollWidth > chip.clientWidth),
          nameWider: chip === null || row.querySelector('.spotlight-name')!.clientWidth > chip.clientWidth,
        };
      }),
    );
    expect(measured.filter((row) => !(row.oneLine && row.pillWhole && row.boardCut && row.nameWider))).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});
