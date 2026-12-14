import { describe, expect, it } from 'vitest';
import { messagesWaitingChip, messageWaitShown } from './message-wait';

const since = '2026-12-12T10:00:00.000Z';
const at = (minutes: number) => Date.parse(since) + minutes * 60_000;

describe('a kept message waiting longer than expected', () => {
  it('says nothing while none waits, or before two minutes', () => {
    expect(messageWaitShown(undefined, at(30))).toBeUndefined();
    expect(messageWaitShown({ since, why: 'it is paused' }, at(1.9))).toBeUndefined();
  });

  it('says how long, then why', () => {
    expect(messageWaitShown({ since, why: 'it needs permission first' }, at(6.5))).toEqual({ label: '6 min', why: 'Waiting longer than expected: it needs permission first' });
    expect(messageWaitShown({ since, why: null }, at(130))).toEqual({ label: '2 h', why: 'Waiting longer than expected' });
  });
});

describe('messages kept for an agent whose session ended', () => {
  const ended = { endedAt: '2026-12-12T09:59:00.000Z', state: 'idle' as const };

  it('waits for its next session, said at once as the daemon says so, nothing starting it again', () => {
    expect(messagesWaitingChip({ ...ended, messagesWaiting: 1, messageWait: { since, why: 'it waits for its next session' } }, at(0))).toEqual({
      label: '1 message waiting for its next session',
      title: 'Kept for its next session: nothing starts it again for a message. Each is typed once it is, as a turn of its own',
    });
    expect(messagesWaitingChip({ ...ended, messagesWaiting: 2, messageWait: { since, why: 'it waits for its next session' } }, at(30))?.label).toBe(
      '2 messages waiting for its next session',
    );
  });

  it('says how long and why for one paused, or kept for a run that wakes it once it can', () => {
    expect(messagesWaitingChip({ endedAt: ended.endedAt, state: 'hibernated', messagesWaiting: 1, messageWait: { since, why: 'it is paused' } }, at(6.5))).toEqual({
      label: '1 message waiting 6 min',
      title: 'Waiting longer than expected: it is paused. Each is typed once it is ready, as a turn of its own',
    });
    const refused = { ...ended, messagesWaiting: 1, messageWait: { since, why: "it can't be woken: its shell is running something" } };
    expect(messagesWaitingChip(refused, at(1))).toEqual({ label: '1 message waiting', title: 'Kept for it: each is typed once it is ready, as a turn of its own' });
  });

  it('says no next session before the daemon has said why, as one kept for a run may yet wake it', () => {
    expect(messagesWaitingChip({ ...ended, messagesWaiting: 1, messageWait: { since, why: null } }, at(0))).toEqual({
      label: '1 message waiting',
      title: 'Kept for it: each is typed once it is ready, as a turn of its own',
    });
  });

  it('says nothing while none waits', () => {
    expect(messagesWaitingChip({ ...ended, messagesWaiting: 0 }, at(0))).toBeUndefined();
  });
});
