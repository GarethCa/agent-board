import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { keptPicture } from './kept-picture';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const NAME = `${'ab'.repeat(32)}.png`;
const OTHER = `${'cd'.repeat(32)}.png`;

let root: string;
let dataDir: string;
let kept: string;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'kept-picture-'));
  dataDir = join(root, 'data');
  kept = join(dataDir, 'pasted-images');
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, NAME), PNG);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('gives the bytes of an image the app kept a copy of', () => {
  expect(Buffer.from(keptPicture(dataDir, NAME)!)).toEqual(PNG);
});

test('gives them when the data folder itself is reached through a link', () => {
  symlinkSync(dataDir, join(root, 'linked'));
  expect(keptPicture(join(root, 'linked'), NAME)).not.toBeNull();
});

test('gives nothing for one that is gone', () => {
  expect(keptPicture(dataDir, OTHER)).toBeNull();
});

test('gives nothing for what is not the bare name of a kept copy', () => {
  writeFileSync(join(dataDir, NAME), PNG);
  writeFileSync(join(kept, 'shot.png'), PNG);
  writeFileSync(join(kept, NAME.replace('png', 'svg')), '<svg/>');
  for (const name of [`../${NAME}`, `../pasted-images/${NAME}`, `./${NAME}`, join(kept, NAME), 'shot.png', NAME.replace('png', 'svg'), `${NAME}\n`, `${NAME}\0`, NAME.toUpperCase(), '', '..', undefined, null, 7, [NAME], { toString: () => NAME }]) {
    expect(keptPicture(dataDir, name), String(name)).toBeNull();
  }
});

test('gives nothing through a link: to a file outside, to another in the folder, or in place of the folder', () => {
  const outside = join(root, 'outside.png');
  writeFileSync(outside, PNG);
  symlinkSync(outside, join(kept, OTHER));
  expect(keptPicture(dataDir, OTHER)).toBeNull();
  rmSync(join(kept, OTHER));
  symlinkSync(NAME, join(kept, OTHER));
  expect(keptPicture(dataDir, OTHER)).toBeNull();

  renameSync(kept, join(root, 'elsewhere'));
  symlinkSync(join(root, 'elsewhere'), kept);
  expect(keptPicture(dataDir, NAME)).toBeNull();
});

test('gives nothing for a file that is not the image its name says, or no file at all', () => {
  writeFileSync(join(kept, OTHER), 'the words of a private file');
  expect(keptPicture(dataDir, OTHER)).toBeNull();
  const jpg = NAME.replace('png', 'jpg');
  writeFileSync(join(kept, jpg), PNG);
  expect(keptPicture(dataDir, jpg)).toBeNull();
  const folder = `${'ef'.repeat(32)}.png`;
  mkdirSync(join(kept, folder));
  expect(keptPicture(dataDir, folder)).toBeNull();
});

test('gives nothing for a file over 20 MB', () => {
  truncateSync(join(kept, NAME), 20 * 1024 * 1024);
  expect(keptPicture(dataDir, NAME)).toHaveLength(20 * 1024 * 1024);
  truncateSync(join(kept, NAME), 20 * 1024 * 1024 + 1);
  expect(keptPicture(dataDir, NAME)).toBeNull();
});
