import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import xtermGraphemes from '@xterm/addon-unicode-graphemes';
import { MAX_SCREEN_LINK_CHARS, serializerOf } from '../src/screen-serializer.ts';

const CLAUDE_LINKS = readFileSync(new URL('../../../fixtures/claude/osc8/links.bin', import.meta.url));
const SIZE = { cols: 40, rows: 8 };

async function showing(data: string | Uint8Array, size = SIZE): Promise<xtermHeadless.Terminal> {
  const terminal = new xtermHeadless.Terminal({ ...size, scrollback: 100, allowProposedApi: true });
  terminal.loadAddon(new xtermGraphemes.UnicodeGraphemesAddon());
  await new Promise<void>((resolve) => terminal.write(data, resolve));
  return terminal;
}

/** Each run of linked cells `terminal` holds, scrollback included: its row, its text and the address behind it. */
function links(terminal: xtermHeadless.Terminal): [row: number, text: string, address: string][] {
  const { _oscLinkService: store } = (terminal as unknown as { _core: { _oscLinkService: { getLinkData(id: number): { uri: string } } } })._core;
  const buffer = terminal.buffer.active;
  const found: [number, string, string][] = [];
  for (let y = 0; y < buffer.length; y++) {
    let last = 0;
    for (let x = 0; x < terminal.cols; x++) {
      const cell = buffer.getLine(y)!.getCell(x)! as unknown as { hasExtendedAttrs(): number; extended: { urlId: number }; getChars(): string };
      const id = cell.hasExtendedAttrs() ? cell.extended.urlId : 0;
      if (id !== 0 && id !== last) found.push([y, '', store.getLinkData(id).uri]);
      if (id !== 0) found.at(-1)![1] += cell.getChars();
      last = id;
    }
  }
  return found;
}

/** What `terminal` shows, scrollback included, every cell with its colours. */
const cells = (terminal: xtermHeadless.Terminal) => {
  const buffer = terminal.buffer.active;
  return Array.from({ length: buffer.length }, (_, y) =>
    Array.from({ length: terminal.cols }, (_, x) => {
      const cell = buffer.getLine(y)!.getCell(x)!;
      return [cell.getChars(), cell.getWidth(), cell.getFgColorMode(), cell.getFgColor(), cell.getBgColorMode(), cell.getBgColor(), cell.isBold(), cell.isUnderline()].join();
    }),
  );
};

const link = (address: string, label: string) => `\x1b]8;;${address}\x07${label}\x1b]8;;\x07`;

/** A fresh terminal filled from what `terminal`'s serializer gives, as a reopened pane is. */
const reopened = async (terminal: xtermHeadless.Terminal) => showing(serializerOf(terminal).serialize({ scrollback: 100 }), { cols: terminal.cols, rows: terminal.rows });

describe("a terminal's saved screen", () => {
  it('keeps the links Claude Code wrote, each row of a wrapped address with the whole of it', async () => {
    const terminal = await showing(CLAUDE_LINKS, { cols: 80, rows: 24 });
    expect(links(terminal).length).toBeGreaterThan(3);

    const again = await reopened(terminal);

    expect(links(again)).toEqual(links(terminal));
    expect(cells(again)).toEqual(cells(terminal));
  });

  it.each([
    ['on the alternate screen', `\x1b[?1049h\x1b[H\x1b[3;5H${link('https://a.test/1', 'PR 12')} is up`],
    ['in the scrollback', `${link('https://a.test/1', 'PR 12')}${'\r\nline'.repeat(30)}`],
    ['side by side', `${link('https://a.test/1', 'one')}${link('https://a.test/2', 'two')} ${link('https://a.test/3', '3')}`],
    ['one character long', link('https://a.test/1', '↗')],
    ['with wide characters and emoji in it', `${link('https://a.test/1', '日本 👩‍💻 ❤️')} after`],
    ['wrapped by the terminal', `${'x'.repeat(30)}${link('https://a.test/1', 'a label longer than the row')} after`],
    ['in colour, the text after it in another', `\x1b[1;34m${link('https://a.test/1', 'blue')}\x1b[0;42m green \x1b[0mplain`],
    ['with a semicolon in its address', link('https://a.test/?a=1;b=2', 'label')],
  ])('keeps a link %s, and changes nothing else it shows', async (_, data) => {
    const terminal = await showing(data);
    expect(links(terminal)).not.toEqual([]);

    const again = await reopened(terminal);

    expect(links(again)).toEqual(links(terminal));
    expect(cells(again)).toEqual(cells(terminal));
    expect([again.buffer.active.cursorX, again.buffer.active.cursorY]).toEqual([terminal.buffer.active.cursorX, terminal.buffer.active.cursorY]);
  });

  it('leaves a link still being written closed, so what comes next is not part of it', async () => {
    const again = await reopened(await showing('\x1b]8;;https://a.test/1\x07half'));
    await new Promise<void>((resolve) => again.write(' more', resolve));
    expect(links(again)).toEqual([[0, 'half', 'https://a.test/1']]);
  });

  it('drops an address too long to open, and what one row of addresses takes over its budget', async () => {
    const long = (n: number) => `https://a.test/${'a'.repeat(n)}`;
    const tooLong = await showing(link(long(3_000), 'label'));
    expect(links(tooLong)).toHaveLength(1);
    expect(links(await reopened(tooLong))).toEqual([]);

    const crowded = await showing(Array.from({ length: 20 }, (_, i) => link(long(2_000 + i), 'ab')).join(''));
    expect(links(crowded)).toHaveLength(20);
    expect(links(await reopened(crowded))).toHaveLength(8);
  });

  it('keeps the links on the newest rows when there are too many for one screen, and all it shows', async () => {
    // One link left open over thousands of short lines: little output, its whole address on every row.
    const terminal = new xtermHeadless.Terminal({ ...SIZE, scrollback: 2_000, allowProposedApi: true });
    const address = `https://a.test/${'a'.repeat(1_985)}`;
    await new Promise<void>((resolve) => terminal.write(`\x1b]8;;${address}\x07${'line\r\n'.repeat(1_500)}last`, resolve));
    const serializer = serializerOf(terminal);

    const saved = serializer.serialize({ scrollback: 2_000 });

    expect(saved.length).toBeGreaterThan(MAX_SCREEN_LINK_CHARS * 0.9);
    expect(saved.length).toBeLessThan(MAX_SCREEN_LINK_CHARS * 1.1);
    const again = new xtermHeadless.Terminal({ ...SIZE, scrollback: 2_000, allowProposedApi: true });
    await new Promise<void>((resolve) => again.write(saved, resolve));
    expect(again.buffer.active.length).toBe(terminal.buffer.active.length);
    const rows = links(again).map(([row]) => row);
    expect(rows).toEqual(Array.from({ length: 500 }, (_, i) => 1_001 + i));
    // The next save starts afresh.
    expect(serializer.serialize({ scrollback: 2_000 })).toBe(saved);
  });

  it('is what the addon alone gives where there are no links', async () => {
    const terminal = await showing(`\x1b[31mred\x1b[0m plain 日本\r\n${'wrapped '.repeat(12)}\r\n\x1b[?1049h\x1b[Halternate\x1b[?1003h`);
    const addon = new xtermSerialize.SerializeAddon();
    terminal.loadAddon(addon);
    expect(serializerOf(terminal).serialize({ scrollback: 100 })).toBe(addon.serialize({ scrollback: 100 }));
  });
});
