import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareFolders, difference, lines, type Picture } from './stale.ts';

type Colour = [number, number, number, number];

/** A white picture with `spots` of other colours on it. */
function picture(width: number, height: number, spots: { x: number; y: number; colour: Colour }[] = []): Picture {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (const { x, y, colour } of spots) data.set(colour, (y * width + x) * 4);
  return { width, height, data };
}

describe('the difference of two pictures', () => {
  it('is none for the same pixels', () => {
    expect(difference(picture(4, 3), picture(4, 3))).toBeUndefined();
  });

  it('is found for one pixel one shade off, the palest there is', () => {
    expect(difference(picture(10, 10), picture(10, 10, [{ x: 9, y: 0, colour: [255, 255, 254, 255] }]))).toEqual({ pixels: 1, share: 0.01, most: 1, box: { x: 9, y: 0, width: 1, height: 1 } });
  });

  it('has the box round every pixel that differs, and the most any differs by', () => {
    const now = picture(10, 10, [
      { x: 7, y: 2, colour: [250, 255, 255, 255] },
      { x: 3, y: 5, colour: [255, 215, 255, 255] },
      { x: 5, y: 8, colour: [255, 255, 255, 253] },
    ]);
    expect(difference(picture(10, 10), now)).toEqual({ pixels: 3, share: 0.03, most: 40, box: { x: 3, y: 2, width: 5, height: 7 } });
  });
});

describe('a run compared with its baselines', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ab-stale-'));
    for (const folder of ['baselines', 'pictures']) mkdirSync(join(dir, folder));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const sharp = createRequire(join(import.meta.dirname, '../../apps/desktop/package.json'))('sharp');
  const save = async (folder: 'baselines' | 'pictures', name: string, { width, height, data }: Picture) =>
    writeFileSync(join(dir, folder, `${name}.png`), await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer());
  /** A picture with `count` pixels a little off white, in a row. */
  const off = (count: number): Picture => picture(20, 10, Array.from({ length: count }, (_, x) => ({ x, y: 4, colour: [255, 255, 250, 255] })));

  it('lists those that differ, worst first, then what has no other half', async () => {
    for (const name of ['pale', 'worse', 'same', 'grown', 'untaken']) await save('baselines', `${name}-visual-darwin`, picture(20, 10));
    await save('baselines', 'elsewhere-visual-win32', picture(20, 10));
    await save('pictures', 'pale-visual-darwin', off(1));
    await save('pictures', 'worse-visual-darwin', off(12));
    await save('pictures', 'same-visual-darwin', picture(20, 10));
    await save('pictures', 'grown-visual-darwin', picture(20, 11));
    await save('pictures', 'unknown-visual-darwin', picture(20, 10));

    expect(lines(await compareFolders(join(dir, 'baselines'), join(dir, 'pictures')))).toEqual([
      "3 of 4 baselines differ from this run's pictures",
      '  grown-visual-darwin.png: was 20×10, now 20×11',
      '  worse-visual-darwin.png: 12 px (6.00%), by up to 5 of 255, in 12×1 at 0,4',
      '  pale-visual-darwin.png: 1 px (0.50%), by up to 5 of 255, in 1×1 at 0,4',
      '',
      'Pictures with no baseline: 1',
      '  unknown-visual-darwin.png',
      '',
      'Baselines this run took no picture for: 1',
      '  untaken-visual-darwin.png',
    ]);
  });

  it('reads the repo\'s own baselines when run as a command', async () => {
    await save('pictures', 'made-up-visual-nowhere', picture(20, 10));
    const said = execFileSync(process.execPath, [join(import.meta.dirname, 'main.ts'), join(dir, 'pictures')], { encoding: 'utf8' });
    expect(said).toBe("0 of 0 baselines differ from this run's pictures\n\nPictures with no baseline: 1\n  made-up-visual-nowhere.png\n");
  });
});
