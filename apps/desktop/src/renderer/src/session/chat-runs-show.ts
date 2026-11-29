// When the chat's Expand all / Collapse all show: always, by default, or only while the pointer or the focus is in the
// line at the chat's top that holds them (Settings › Board › Agent tiles).

export type ChatRunsShow = 'always' | 'hover';

/** The saved setting: always, unless it was set to show on hover. */
export function chatRunsShowFrom(saved: unknown): ChatRunsShow {
  return saved === 'hover' ? 'hover' : 'always';
}
