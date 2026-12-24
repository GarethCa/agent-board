import { expect, it } from 'vitest';
import { diffJumpOf, diffJumpShown, requestDiffJump } from './diff-jump';

const pr = { repo: 'acme/app', number: 7 };

it('keeps the line asked for last, for the tab of its pull request alone', () => {
  requestDiffJump(pr, { file: 'src/charge.ts', line: 88 });
  expect(diffJumpOf({ repo: 'Acme/App', number: 7 })).toMatchObject({ file: 'src/charge.ts', line: 88, shown: false });
  expect(diffJumpOf({ repo: 'acme/app', number: 8 })).toBeUndefined();
});

it('is scrolled to once, until it is asked for again', () => {
  requestDiffJump(pr, { file: 'src/charge.ts', line: 88 });
  const first = diffJumpOf(pr)!;
  diffJumpShown(first);
  expect(diffJumpOf(pr)?.shown).toBe(true);
  requestDiffJump(pr, { file: 'src/charge.ts', line: 88 });
  diffJumpShown(first);
  expect(diffJumpOf(pr)?.shown).toBe(false);
});
