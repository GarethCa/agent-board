import { describe, expect, it, vi } from 'vitest';
import { MAX_CAPTURE_PNG_BYTES, MAX_WHITEBOARD_EXPORT_BYTES, type WhiteboardView } from '@agent-board/daemon/protocol';
import type { ExportAsk, SheetToDraw } from '../shared/whiteboard-export';
import { createExporter, saveDialog, type PaintedPage, type PickPath } from './exporter';
import { MAX_PAGES_SIZE, TOO_BIG } from './export-files';

const PAGE = { svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>', width: 800, height: 600 };
const VIEW = { whiteboard: { id: 'w', title: 'Plan' }, items: [] } as unknown as WhiteboardView;
const ask = (format: ExportAsk['format'], name = 'Plan'): ExportAsk => ({ id: 'w', format, scope: { kind: 'whole' }, name });

function setUp(answer: unknown = { pages: [PAGE], fonts: [] }, image: () => Promise<string | undefined> = () => Promise.resolve(undefined)) {
  const files = new Map<string, string>();
  const fresh: string[] = [];
  const painted: string[] = [];
  const draw = vi.fn<(sheet: SheetToDraw) => Promise<unknown>>(() => Promise.resolve(answer));
  const png = vi.fn(({ width, height }: { width: number; height: number }) => Promise.resolve(Buffer.from(`png ${width}×${height}`)));
  const copy = vi.fn(() => Promise.resolve());
  const makeFolder = vi.fn<(path: string) => Promise<void>>(() => Promise.resolve());
  const exporter = createExporter({
    read: () => Promise.resolve(VIEW),
    agents: () => Promise.resolve([]),
    draw,
    parts: { font: () => Promise.resolve(undefined), image },
    png,
    pdf: async (pages: AsyncIterable<PaintedPage>) => {
      for await (const { width, height } of pages) painted.push(`${width}×${height}`);
      return Buffer.from(`pdf ${painted.join(' ')}`);
    },
    copy,
    write: (path, bytes, isFresh = false) => {
      files.set(path, String(bytes));
      if (isFresh) fresh.push(path);
      return Promise.resolve();
    },
    makeFolder,
  });
  return { exporter, files, fresh, painted, draw, png, copy, makeFolder };
}
const NEVER = new AbortController().signal;
const to = (path: string | undefined) => vi.fn<PickPath>(() => Promise.resolve(path));

describe('a drawing for an agent', () => {
  it('is handed back, and written, copied and asked about nowhere', async () => {
    const { exporter, files, copy, draw } = setUp();
    expect(await exporter.forAgent({ id: 'w', format: 'pdf', section: 's' }, NEVER)).toEqual({ bytes: Buffer.from('pdf 800×600'), scale: 1 });
    expect(draw.mock.calls[0]![0]).toMatchObject({ scope: { kind: 'section', id: 's' }, paged: true });
    expect(String((await exporter.forAgent({ id: 'w', format: 'svg', section: null }, NEVER)).bytes)).toMatch(/^<svg/);
    expect(draw.mock.calls[1]![0]).toMatchObject({ scope: { kind: 'whole' }, paged: false });
    expect([files.size, copy.mock.calls.length]).toEqual([0, 0]);
  });

  it('is as small as a model takes one when it is only to look at', async () => {
    const { exporter, png } = setUp({ pages: [{ ...PAGE, width: 3_136 }], fonts: [] });
    expect(await exporter.forAgent({ id: 'w', format: 'look', section: null }, NEVER)).toEqual({ bytes: Buffer.from('png 1568×300'), scale: 0.5 });
    png.mockResolvedValueOnce(Buffer.alloc(MAX_CAPTURE_PNG_BYTES * 4));
    const { bytes, scale } = await exporter.forAgent({ id: 'w', format: 'look', section: null }, NEVER);
    expect([String(bytes), scale < 0.25]).toEqual(['png 706×135', true]);
  });

  it('is refused when the file is over what agents may have', async () => {
    const { exporter, png } = setUp({ pages: [{ ...PAGE, svg: PAGE.svg.replace('<rect', `<desc>${'x'.repeat(MAX_WHITEBOARD_EXPORT_BYTES)}</desc><rect`) }], fonts: [] });
    await expect(exporter.forAgent({ id: 'w', format: 'svg', section: null }, NEVER)).rejects.toThrow('at most 10 MB');
    png.mockResolvedValue(Buffer.alloc(MAX_WHITEBOARD_EXPORT_BYTES + 1));
    await expect(exporter.forAgent({ id: 'w', format: 'png', section: null }, NEVER)).rejects.toThrow('at most 10 MB');
  });

  it('is not started once nobody waits for it, and holds up no export after it', async () => {
    const { exporter, draw, files } = setUp();
    await expect(exporter.forAgent({ id: 'w', format: 'png', section: null }, AbortSignal.abort(new Error('dropped')))).rejects.toThrow('dropped');
    expect(draw).not.toHaveBeenCalled();
    await exporter.save(ask('svg'), to('/out/a.svg'));
    expect(files.size).toBe(1);
  });
});

describe('an export of a drawing', () => {
  it('is drawn and written where the user says, a PNG at twice its size', async () => {
    const { exporter, files } = setUp();
    const pick = to('/out/plan.png');
    expect(await exporter.save(ask('png', 'Plan: a/b'), pick)).toEqual({ path: '/out/plan.png', smaller: false });
    expect(pick.mock.calls[0]).toEqual(['Plan a b.png', { name: 'PNG image', extension: 'png' }]);
    expect([...files]).toEqual([['/out/plan.png', 'png 1600×1200']]);
  });

  it('is not drawn when the user calls it off', async () => {
    const { exporter, files, draw } = setUp();
    expect(await exporter.save(ask('svg'), to(undefined))).toBeNull();
    expect(draw).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it('says when it had to be made smaller', async () => {
    const { exporter } = setUp({ pages: [{ ...PAGE, width: 9_000 }], fonts: [] });
    expect(await exporter.save(ask('png'), to('/out/a.png'))).toMatchObject({ smaller: true });
  });

  it('is copied with no dialog and no file', async () => {
    const { exporter, files, copy } = setUp();
    const pick = to('/out/a.png');
    await exporter.save(ask('copy'), pick);
    expect(copy).toHaveBeenCalledWith(Buffer.from('png 1600×1200'));
    expect(pick).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it('asks only a PDF for a page a section', async () => {
    const { exporter, files, draw } = setUp({ pages: [PAGE, { ...PAGE, width: 400 }], fonts: [] });
    expect(await exporter.save(ask('pdf'), to('/out/a.pdf'))).toEqual({ path: '/out/a.pdf', smaller: false });
    expect(files.get('/out/a.pdf')).toBe('pdf 800×600 400×600');
    await exporter.save(ask('svg'), to('/out/a.svg'));
    expect(draw.mock.calls.map(([sheet]) => sheet.paged)).toEqual([true, false]);
  });

  it('says when a page of a PDF had to be made smaller', async () => {
    const { exporter } = setUp({ pages: [PAGE, { ...PAGE, width: 40_000 }], fonts: [] });
    expect(await exporter.save(ask('pdf'), to('/out/a.pdf'))).toMatchObject({ smaller: true });
  });

  it('stops a PDF, and writes nothing, once its pages are too much together', async () => {
    const picture = { ...PAGE, svg: `<svg xmlns="http://www.w3.org/2000/svg"><image href="agent-board-image://${'a1'.repeat(32)}.png"/></svg>` };
    const href = `data:image/png;base64,${'A'.repeat(MAX_PAGES_SIZE / 3)}`;
    const { exporter, files, painted } = setUp({ pages: Array.from({ length: 50 }, () => picture), fonts: [] }, () => Promise.resolve(href));
    await expect(exporter.save(ask('pdf'), to('/out/a.pdf'))).rejects.toThrow(TOO_BIG);
    // Each was made only once the last was painted, so the other 47 never were.
    expect(painted).toHaveLength(2);
    expect(files.size).toBe(0);
  });

  it('writes nothing when what was drawn is no sheet, or has a script in it, and does the next one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { exporter, files, draw } = setUp({ pages: [{ ...PAGE, svg: '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>' }], fonts: [] });
    await expect(exporter.save(ask('svg'), to('/out/a.svg'))).rejects.toThrow('It could not be drawn.');
    expect(files.size).toBe(0);
    draw.mockResolvedValueOnce({ pages: [PAGE], fonts: [] });
    await exporter.save(ask('svg'), to('/out/b.svg'));
    expect([...files.keys()]).toEqual(['/out/b.svg']);
  });

  it('is drawn one at a time', async () => {
    const { exporter, draw } = setUp();
    let finish: (answer: unknown) => void = () => {};
    draw.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = exporter.save(ask('copy'), to(undefined));
    const second = exporter.save(ask('copy'), to(undefined));
    await vi.waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
    finish({ pages: [PAGE], fonts: [] });
    await Promise.all([first, second]);
    expect(draw).toHaveBeenCalledTimes(2);
  });
});

describe('an export of source', () => {
  it('is one file for one block', async () => {
    const { exporter, files } = setUp();
    await exporter.source({ kind: 'mermaid', name: 'Plan', files: [{ name: 'Diagram', text: 'graph TD' }] }, to('/out/Plan.mmd'));
    expect([...files]).toEqual([['/out/Plan.mmd', 'graph TD']]);
  });

  it('is a new folder of files for several, none named out of it', async () => {
    const { exporter, files, fresh, makeFolder } = setUp();
    const text = 'a';
    expect(await exporter.source({ kind: 'markdown', name: 'Plan', files: [{ name: '../../x', text }, { name: 'Why', text }, { name: 'why', text }] }, to('/out/Plan'))).toEqual({ path: '/out/Plan' });
    expect(makeFolder).toHaveBeenCalledWith('/out/Plan');
    expect([...files.keys()]).toEqual(['/out/Plan/x.md', '/out/Plan/Why.md', '/out/Plan/why 2.md']);
    expect(fresh).toEqual([...files.keys()]);
  });

  it('writes nothing in a folder that is there already', async () => {
    const { exporter, files, makeFolder } = setUp();
    makeFolder.mockRejectedValueOnce(new Error('There is already something there.'));
    await expect(exporter.source({ kind: 'markdown', name: 'Plan', files: [{ name: 'a', text: '' }, { name: 'b', text: '' }] }, to('/out/Plan'))).rejects.toThrow('already');
    expect(files.size).toBe(0);
  });
});

it('asks for a file of its kind, or for a folder', () => {
  expect(saveDialog('Plan.svg', { name: 'SVG image', extension: 'svg' })).toMatchObject({ defaultPath: 'Plan.svg', filters: [{ name: 'SVG image', extensions: ['svg'] }] });
  expect(saveDialog('Plan', { name: 'Markdown' })).not.toHaveProperty('filters');
});
