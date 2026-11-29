import { HARNESS_LABELS, type Harness } from '@agent-board/daemon/protocol';

/** How the app shows each harness: its name, and the colour of its mark. */
export const HARNESSES: Record<Harness, { label: string; color: string }> = {
  claude: { label: HARNESS_LABELS.claude, color: 'var(--harness-claude)' },
  codex: { label: HARNESS_LABELS.codex, color: 'var(--harness-codex)' },
};
