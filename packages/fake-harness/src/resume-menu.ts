/**
 * The menu Claude Code may open as it resumes a large conversation left for a while. Nothing here was recorded from a
 * real session: its two rows are text in Claude Code 2.1.358's own build, and the rest of its look is a guess. Its pointer
 * starts on the first row. A message typed at it is lost, and the Enter after it picks that row, which runs `/compact`
 * and leaves the prompt empty: transcripts of 10 agents woken by a message show it. It may have other rows
 * (`Don't ask again`, in Claude's documentation).
 */

/** The row that carries on from a summary of the conversation, where the pointer starts. */
export const RESUME_SUMMARY_ROW = 'Resume from summary (instant, recommended)';

/** The row that carries on with the whole conversation. */
export const RESUME_FULL_ROW = 'Resume full session as-is';

/** The rows of a menu no Claude has, for one the board doesn't know. */
const OTHER_ROWS = ['Carry on, condensed', 'Carry on with everything'] as const;

/** The menu, its pointer on `on`; with `other`, a menu in words of its own. */
export function drawResumeMenu(on: 'summary' | 'full' = 'summary', other = false): string[] {
  const [first, second] = other ? OTHER_ROWS : [RESUME_SUMMARY_ROW, RESUME_FULL_ROW];
  return [
    '─'.repeat(80),
    other ? ' How should Claude carry on?' : ' Resuming the full session uses a lot of your usage limits. Resuming from a summary uses less.',
    '',
    ` ${on === 'summary' ? '❯' : ' '} 1. ${first}`,
    ` ${on === 'full' ? '❯' : ' '} 2. ${second}`,
    '',
    ' Enter to confirm · Esc to cancel',
  ];
}
