import type { RestartAgentResult } from '../../../preload/api';
import { ipcErrorMessage } from '../../../shared/errors';
import { WAKE_ANYWAY_WHERE, wakeBusyText } from '../board/paused';
import { messageWith, type Attachment } from './attachments';
import type { SentMessage } from './sent-messages';

/** What sending asks of the message box and the app. */
export interface BoxSending {
  /** Starts an ended agent again in its conversation; left out for one that is running. */
  wake?(): Promise<RestartAgentResult>;
  /** The attachments in the box now. */
  attached(): readonly Attachment[];
  send(text: string, paths: string[], shown: SentMessage['shown']): void;
  /** Takes what was sent out of the box. */
  taken(attachments: readonly Attachment[]): void;
}

/**
 * Sends the message a box held as Send was pressed, once its agent is up; or says why it didn't, leaving everything in
 * the box. An attachment removed while the agent woke stays out of the message, and one added meanwhile stays in the box.
 */
export async function sendFromBox(words: string, pressed: readonly Attachment[], { wake, attached, send, taken }: BoxSending): Promise<string | undefined> {
  if (wake !== undefined) {
    try {
      const woke = await wake();
      if (woke.status === 'busy') return `${wakeBusyText(woke.message)} ${WAKE_ANYWAY_WHERE}`;
    } catch (error) {
      return `Could not wake it: ${ipcErrorMessage(error)}`;
    }
  }
  const still = new Set(attached().map((each) => each.id));
  const attachments = pressed.filter((each) => still.has(each.id));
  if (words.trim() === '' && attachments.length === 0) return undefined;
  const paths = attachments.flatMap((each) => each.path ?? []);
  send(messageWith(words, paths), paths, paths.length === 0 ? undefined : { words: words.trim(), attachments });
  taken(attachments);
  return undefined;
}
