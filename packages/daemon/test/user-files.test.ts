import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withPlainFile } from '../src/user-files.ts';
import { namedPipe, tempDataDir } from './helpers.ts';

describe('reading a plain file', () => {
  it('reads only a plain file whose path goes through no link, neither its own name nor a folder', () => {
    const folder = realpathSync(tempDataDir());
    const at = (...names: string[]) => join(folder, ...names);
    const read = (path: string) => withPlainFile(path, (file) => readFileSync(file, 'utf8'));
    mkdirSync(at('docs'));
    writeFileSync(at('docs', 'plan.md'), 'one');
    symlinkSync(at('docs', 'plan.md'), at('link.md'));
    symlinkSync(at('docs'), at('linked'));

    expect(read(at('docs', 'plan.md'))).toBe('one');
    expect(() => read(at('link.md'))).toThrow('its path goes through a link');
    expect(() => read(at('linked', 'plan.md'))).toThrow('its path goes through a link');
    expect(() => read(at('docs'))).toThrow('it is not a plain file');
    expect(() => read(namedPipe(at('pipe.md')))).toThrow('it is not a plain file');
    expect(() => read(at('missing.md'))).toThrow('ENOENT');
  });
});
