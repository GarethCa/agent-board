import { describe, expect, it } from 'vitest';
import { codexPatch } from '../src/codex-patch.ts';

const asks = (command: unknown, fields: Record<string, unknown> = {}) => ({ hook_event_name: 'PermissionRequest', tool_name: 'apply_patch', cwd: '/work/proj', tool_input: { command }, ...fields });
const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');

describe('codexPatch', () => {
  it('reads the files an edit touches, absolute and sorted, with its grant in words', () => {
    expect(codexPatch(asks(patch('*** Update File: src/b.ts', '@@', '-old', '+new', '*** Add File: /tmp/a.ts', '+x')))).toEqual({
      files: ['/tmp/a.ts', '/work/proj/src/b.ts'],
      grant: 'edits to src/b.ts, /tmp/a.ts',
    });
  });

  it("counts a deleted file, and a move's target with its source, as Codex lists them", () => {
    expect(codexPatch(asks(patch('*** Update File: a.ts', '*** Move to: b.ts', '@@', '-x', '+y', '*** Delete File: c.ts')))).toEqual({
      files: ['/work/proj/a.ts', '/work/proj/b.ts', '/work/proj/c.ts'],
      grant: 'edits to these 3 files',
    });
  });

  it("does not take a file's own text for a header", () => {
    const text = patch('*** Update File: notes.md', '@@', ' *** Delete File: kept.ts', '+*** Add File: added.ts', '-x');
    expect(codexPatch(asks(text))?.files).toEqual(['/work/proj/notes.md']);
  });

  it('reads an indented header outside an update, and names a file touched twice once', () => {
    const text = patch('  *** Add File: a.ts', '+x', '*** Update File: ./a.ts', '@@', '-x', '+y');
    expect(codexPatch(asks(text))?.files).toEqual(['/work/proj/a.ts']);
  });

  it.each([
    ['another tool', asks(patch('*** Add File: a.ts'), { tool_name: 'Bash' })],
    ['no patch', asks(undefined)],
    ['a patch naming no file', asks(patch())],
    ['no folder to resolve its files in', asks(patch('*** Add File: a.ts'), { cwd: undefined })],
    ['a patch for another environment', asks(patch('*** Environment ID: remote', '*** Add File: a.ts'))],
  ])('is null for %s', (_what, payload) => expect(codexPatch(payload)).toBeNull());
});
