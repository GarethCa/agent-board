import type { WorktreeUsage } from '@agent-board/daemon/protocol';

/** A size on disk, in the units Finder shows: "340 MB", "2.1 GB". */
export function diskText(bytes: number): string {
  if (bytes < 1e6) return 'under 1 MB';
  if (bytes < 999.5e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/** What the agents' worktrees take, as far as it is measured. */
export function usageText({ measuring, worktrees, measured, bytes }: WorktreeUsage): string {
  if (worktrees === 0) return measuring ? 'Measuring…' : 'No worktrees';
  const count = `${worktrees} worktree${worktrees === 1 ? '' : 's'}`;
  if (measuring) return `${diskText(bytes)} so far, ${measured} of ${count} measured`;
  if (measured < worktrees) return `At least ${diskText(bytes)} in ${count}: ${worktrees - measured} could not be measured`;
  return `${diskText(bytes)} in ${count}`;
}
