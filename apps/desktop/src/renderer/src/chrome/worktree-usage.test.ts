import { describe, expect, it } from 'vitest';
import { diskText, usageText } from './worktree-usage';

const usage = { measuring: false, worktrees: 3, measured: 3, bytes: 2_140_000_000, kept: [], cleaned: [] };

describe('the disk worktrees use', () => {
  it('is in the units Finder shows', () => {
    expect(diskText(4096)).toBe('under 1 MB');
    expect(diskText(340_400_000)).toBe('340 MB');
    expect(diskText(999_900_000)).toBe('1.0 GB');
    expect(diskText(2_140_000_000)).toBe('2.1 GB');
  });

  it('says how much, and of how many', () => {
    expect(usageText(usage)).toBe('2.1 GB in 3 worktrees');
    expect(usageText({ ...usage, worktrees: 1, measured: 1 })).toBe('2.1 GB in 1 worktree');
    expect(usageText({ ...usage, worktrees: 0, measured: 0, bytes: 0 })).toBe('No worktrees');
  });

  it('never passes a part off as the whole', () => {
    expect(usageText({ ...usage, measuring: true, measured: 1 })).toBe('2.1 GB so far, 1 of 3 worktrees measured');
    expect(usageText({ ...usage, measured: 2 })).toBe('At least 2.1 GB in 3 worktrees: 1 could not be measured');
  });
});
