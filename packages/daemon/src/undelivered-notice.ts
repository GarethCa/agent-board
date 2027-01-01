// What an agent is typed when its message to another agent was not delivered.
import { plural } from './text-words.ts';
import { typedName } from './typed-name.ts';

/** How much of the message the notice quotes. */
const NOTICE_EXCERPT = 120;

export interface UndeliveredNotice {
  /** The agent the message was for, its ref, and whether its session has ended. */
  to: { name: string; ref: string; ended: boolean };
  /** How many messages to it were lost since its sender last read a notice. */
  lost: number;
  /** Why the last was not delivered; one about the agent starts with its name (`impl needs permission first`). */
  reason: string;
  /** The last message, on one line. */
  said: string;
}

/** The board's notice to the sender: which agent did not get its message, why, how it began, and how to send it again. */
export function undeliveredNotice({ to, lost, reason, said }: UndeliveredNotice): string {
  const excerpt = said.length > NOTICE_EXCERPT ? `${said.slice(0, NOTICE_EXCERPT).trimEnd()}…` : said;
  const why = reason.startsWith(`${to.name} `) ? `it${reason.slice(to.name.length)}` : reason;
  const messages = lost === 1 ? 'Your message' : `Your ${plural(lost, 'message')}`;
  const send = `\`agent-board send ${to.ref} -- '…'\``;
  return [
    `[agent-board] ${messages} to ${typedName(to.name)} (${to.ref}) ${lost === 1 ? 'was' : 'were'} not delivered: ${why}. The last began: "${excerpt}"`,
    to.ended
      ? `Restart it with \`agent-board restart ${to.ref}\`, then send it again with ${send}, if it still matters.`
      : `Send it again with ${send} if it still matters.`,
  ].join('\n');
}
