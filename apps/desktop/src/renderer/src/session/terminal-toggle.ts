// ⌥⌘T in an agent's own window under the Simplified design: from its chat or timeline to its terminal, and back.

import type { ConversationAs } from './conversation-as';
import type { SessionView } from './session-view';

/**
 * Whether a body's own view can be seen: its window or tab shown, and no Review or Activity covering it, which would
 * hide the switch a key changes.
 */
export function viewSeen({ shown, covered }: { shown: boolean; covered: boolean }): boolean {
  return shown && !covered;
}

/** Whether a body answers ⌥⌘T: an agent's own window under the Simplified design, while its view can be seen. */
export function hearsTerminalToggle({ agentWindow, hasAgent, seen }: { agentWindow: boolean; hasAgent: boolean; seen: boolean }): boolean {
  return agentWindow && hasAgent && seen;
}

/** Where ⌥⌘T goes: from the chat or timeline to the terminal; from the terminal back to the one last shown, or to the conversation as it is shown when neither has shown yet. */
export function terminalToggleTarget(chat: boolean, lastConversation: SessionView | undefined, conversationAs: ConversationAs): SessionView {
  return chat ? 'terminal' : (lastConversation ?? conversationAs);
}

/** Whether a pick goes back to the terminal from the chat or the timeline: the terminal, hidden till then, takes the keyboard. */
export function backToTerminal(was: SessionView, next: SessionView): boolean {
  return was !== 'terminal' && next === 'terminal';
}
