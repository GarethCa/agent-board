import { describe, expect, it } from 'vitest';
import { undeliveredNotice } from '../src/undelivered-notice.ts';

const to = { name: 'The user', ref: 'agent:1', ended: false };

describe('the notice of a message that was not delivered', () => {
  it('has the receiver’s name in quotation marks, and once only: a reason that starts with it says “it”', () => {
    expect(undeliveredNotice({ to, lost: 1, reason: 'The user needs permission first', said: 'Hi' })).toBe(
      '[agent-board] Your message to “The user” (agent:1) was not delivered: it needs permission first. The last began: "Hi"\n' +
        "Send it again with `agent-board send agent:1 -- '…'` if it still matters.",
    );
  });

  it('leaves any other reason as it is, and counts the messages lost', () => {
    expect(undeliveredNotice({ to, lost: 3, reason: 'The username is taken', said: 'Hi' })).toContain('Your 3 messages to “The user” (agent:1) were not delivered: The username is taken.');
  });

  it('cuts a long message short, and says to restart an ended agent first', () => {
    const notice = undeliveredNotice({ to: { ...to, ended: true }, lost: 1, reason: 'it ended', said: 'x'.repeat(200) });
    expect(notice).toContain(`The last began: "${'x'.repeat(120)}…"`);
    expect(notice).toContain('Restart it with `agent-board restart agent:1`, then send it again');
  });
});
