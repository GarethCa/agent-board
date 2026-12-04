import { expect, it } from 'vitest';
import { repoName } from './boards-menu';

it("names a board's default repo by its last part, from a path or a URL", () => {
  expect(repoName('/Users/me/code/agent-board')).toBe('agent-board');
  expect(repoName('/Users/me/code/agent-board/')).toBe('agent-board');
  expect(repoName('git@github.com:someone/agent-board.git')).toBe('agent-board');
  expect(repoName('https://github.com/someone/agent-board')).toBe('agent-board');
  expect(repoName('agent-board')).toBe('agent-board');
});
