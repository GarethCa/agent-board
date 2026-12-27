// The process that goes through folders goes down by their names alone, whatever its script is given.
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { isPathInside, walkFolders } from '../src/folder-walk.ts';
import { tempDataDir } from './helpers.ts';

it.each(['..', '.', ''])('never goes into %j as a folder', async (name) => {
  const folder = join(realpathSync(tempDataDir()), 'folder');
  mkdirSync(join(folder, 'd'), { recursive: true });
  const script = `run(() => { enter('d'); enter(JSON.parse(process.argv[1])[0]); require('node:fs').writeFileSync('made', ''); });`;
  await expect(walkFolders(script, [name], folder, 'read')).rejects.toThrow(`${JSON.stringify(name)} isn't the name of a folder in it`);
  for (const at of [folder, join(folder, 'd')]) expect(existsSync(join(at, 'made'))).toBe(false);
});

it('takes a path of names alone for one inside a folder', () => {
  for (const path of ['a', 'a/b.md', '..a/b..', '.agents/...', ' /a']) expect(isPathInside(path)).toBe(true);
  for (const path of ['', '/', '/a', 'a/', 'a//b', '.', './a', 'a/.', '..', '../a', 'a/../b', 'a/..']) expect(isPathInside(path)).toBe(false);
});
