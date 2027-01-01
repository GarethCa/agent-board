/** Which visual baselines differ from a run's own pictures by any amount, however pale or small: the visual check lets some of it pass. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** What this uses of sharp, which is the desktop app's package, not the root's. */
type Sharp = (png: Buffer) => { ensureAlpha(): { raw(): { toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }> } } };
const sharp = createRequire(join(import.meta.dirname, '../../apps/desktop/package.json'))('sharp') as Sharp;

/** A picture's pixels, four bytes each: red, green, blue and alpha. */
export interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

interface Difference {
  /** How many pixels differ, and their share of the picture, from 0 to 1. */
  pixels: number;
  share: number;
  /** The most any one colour of a pixel differs, of 255. */
  most: number;
  /** The smallest box round them all. */
  box: { x: number; y: number; width: number; height: number };
}

/** How `now` differs from `before`, a picture of the same size, or undefined if no pixel does. */
export function difference(before: Picture, now: Picture): Difference | undefined {
  let pixels = 0;
  let most = 0;
  let [left, top, right, bottom] = [before.width, before.height, -1, -1];
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      const at = (y * before.width + x) * 4;
      let by = 0;
      for (let c = at; c < at + 4; c++) by = Math.max(by, Math.abs(before.data[c]! - now.data[c]!));
      if (by === 0) continue;
      pixels += 1;
      most = Math.max(most, by);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (pixels === 0) return undefined;
  return { pixels, share: pixels / (before.width * before.height), most, box: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } };
}

async function read(path: string): Promise<Picture> {
  const { data, info } = await sharp(readFileSync(path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

interface Stale {
  name: string;
  /** How it differs, or both sizes where they are not the same. */
  by: Difference | { before: string; now: string };
}

interface Report {
  /** Worst first: another size, then the most pixels. */
  stale: Stale[];
  same: number;
  /** Pictures with no baseline. */
  unknown: string[];
  /** Baselines of the pictures' platform that the run took no picture for. */
  untaken: string[];
}

const pngs = (folder: string): string[] => readdirSync(folder).filter((name) => name.endsWith('.png')).sort();
const platformOf = (name: string): string => name.slice(name.lastIndexOf('-'));
const sizeOf = ({ width, height }: Picture): string => `${width}×${height}`;
const pixelsOf = ({ by }: Stale): number => ('pixels' in by ? by.pixels : Number.MAX_SAFE_INTEGER);

/** Compares each picture in `pictures` with the baseline of its name in `baselines`. */
export async function compareFolders(baselines: string, pictures: string): Promise<Report> {
  const taken = pngs(pictures);
  const platforms = new Set(taken.map(platformOf));
  const untaken = pngs(baselines).filter((name) => platforms.has(platformOf(name)) && !taken.includes(name));
  const report: Report = { stale: [], same: 0, unknown: [], untaken };
  for (const name of taken) {
    if (!existsSync(join(baselines, name))) {
      report.unknown.push(name);
      continue;
    }
    const before = await read(join(baselines, name));
    const now = await read(join(pictures, name));
    const by = sizeOf(before) === sizeOf(now) ? difference(before, now) : { before: sizeOf(before), now: sizeOf(now) };
    if (by === undefined) report.same += 1;
    else report.stale.push({ name, by });
  }
  report.stale.sort((a, b) => pixelsOf(b) - pixelsOf(a));
  return report;
}

/** The report as lines to print. */
export function lines({ stale, same, unknown, untaken }: Report): string[] {
  const list = (title: string, names: string[]): string[] => (names.length === 0 ? [] : ['', `${title}: ${names.length}`, ...names.map((name) => `  ${name}`)]);
  return [
    `${stale.length} of ${stale.length + same} baselines differ from this run's pictures`,
    ...stale.map(({ name, by }) =>
      'pixels' in by
        ? `  ${name}: ${by.pixels} px (${(by.share * 100).toFixed(by.share < 0.001 ? 4 : 2)}%), by up to ${by.most} of 255, in ${by.box.width}×${by.box.height} at ${by.box.x},${by.box.y}`
        : `  ${name}: was ${by.before}, now ${by.now}`,
    ),
    ...list('Pictures with no baseline', unknown),
    ...list('Baselines this run took no picture for', untaken),
  ];
}
