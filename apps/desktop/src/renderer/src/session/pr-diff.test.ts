import { describe, expect, it } from 'vitest';
import { diffLines, diffTarget, lineIndex } from './pr-diff';

describe("a PR tab's diff", () => {
  it('numbers each line of a hunk on its side, additions and deletions told apart', () => {
    expect(diffLines('@@ -3,3 +3,4 @@ function login() {\n context\n-old\n+new\n+more\n end')).toEqual([
      { kind: 'hunk', text: '@@ -3,3 +3,4 @@ function login() {' },
      { kind: 'context', text: 'context', old: 3, new: 3 },
      { kind: 'deletion', text: 'old', old: 4 },
      { kind: 'addition', text: 'new', new: 4 },
      { kind: 'addition', text: 'more', new: 5 },
      { kind: 'context', text: 'end', old: 5, new: 6 },
    ]);
  });

  it("starts each hunk at its own lines, and keeps git's no-newline note as a note", () => {
    expect(diffLines('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n@@ -10,0 +11 @@\n+c')).toEqual([
      { kind: 'hunk', text: '@@ -1 +1 @@' },
      { kind: 'deletion', text: 'a', old: 1 },
      { kind: 'note', text: '\\ No newline at end of file' },
      { kind: 'addition', text: 'b', new: 1 },
      { kind: 'hunk', text: '@@ -10,0 +11 @@' },
      { kind: 'addition', text: 'c', new: 11 },
    ]);
  });

  it('is nothing for no patch', () => {
    expect(diffLines('')).toEqual([]);
  });
});

describe('where a line of the file is in its diff', () => {
  // Rows: 0 the hunk, 1 context 10/10, 2 deletion 11, 3 addition 11, 4 addition 12, 5 context 12/13.
  const lines = diffLines('@@ -10,3 +10,4 @@\n a\n-b\n+c\n+d\n e');

  it('is the row with that number in the new file, not the old one', () => {
    expect(lineIndex(lines, 11)).toBe(3);
    expect(lineIndex(lines, 13)).toBe(5);
  });

  it('is never a deleted line that had the number before', () => {
    expect(lineIndex(diffLines('@@ -40,2 +10,1 @@\n a\n-b'), 41)).toBeUndefined();
  });

  it('is none for a line the diff leaves out', () => {
    expect(lineIndex(lines, 88)).toBeUndefined();
  });
});

describe('what a jump lands on', () => {
  const files = [
    { path: 'src/charge.ts', patch: '@@ -1,1 +1,2 @@\n a\n+b' },
    { path: 'src/new.ts', previousPath: 'src/old.ts', patch: '@@ -1,1 +1,1 @@\n a' },
    { path: 'logo.png' },
  ];

  it('is the line’s row in its file', () => {
    expect(diffTarget(files, { file: 'src/charge.ts', line: 2 })).toEqual({ path: 'src/charge.ts', row: 2 });
  });

  it('is the file itself with no line, a line the diff leaves out, or no diff to show', () => {
    expect(diffTarget(files, { file: 'src/charge.ts' })).toEqual({ path: 'src/charge.ts' });
    expect(diffTarget(files, { file: 'src/charge.ts', line: 90 })).toEqual({ path: 'src/charge.ts' });
    expect(diffTarget(files, { file: 'logo.png', line: 1 })).toEqual({ path: 'logo.png' });
  });

  it('finds a renamed file by the name it had', () => {
    expect(diffTarget(files, { file: 'src/old.ts', line: 1 })).toEqual({ path: 'src/new.ts', row: 1 });
  });

  it('is nothing for a file the pull request doesn’t show', () => {
    expect(diffTarget(files, { file: 'src/gone.ts', line: 1 })).toBeUndefined();
  });
});
