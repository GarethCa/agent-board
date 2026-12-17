// When the chat's Expand all / Collapse all show: always, by default, or only while the pointer is over the chat or its
// header, or the focus is in the header (Settings › Board › Agent tiles).

export type ChatRunsShow = 'always' | 'hover';

/** The saved setting: always, unless it was set to show on hover. */
export function chatRunsShowFrom(saved: unknown): ChatRunsShow {
  return saved === 'hover' ? 'hover' : 'always';
}
