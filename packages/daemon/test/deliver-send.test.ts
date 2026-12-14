import { describe, expect, it } from 'vitest';
import { deliverSend } from '../src/deliver-send.ts';
import { refusedForNow } from '../src/deliveries.ts';
import { invalidParams } from '../src/params.ts';

/** Agents whose `answer` refuses with `refusal`, recording what is kept for after a turn. */
function agents(refusal: Error) {
  const kept: { text: string; key?: string; from?: string }[] = [];
  return {
    kept,
    agents: {
      answer: () => Promise.reject(refusal),
      queueAfterTurn: (_sessionId: string, item: { text: string; key?: string; from?: string }) => {
        kept.push({ text: item.text, ...(item.key === undefined ? {} : { key: item.key }), ...(item.from === undefined ? {} : { from: item.from }) });
        return {};
      },
      userTyping: () => false,
    },
  };
}

describe('a send refused as it waited its turn to be typed', () => {
  it('is kept for after the turn when what stood in its way passes by itself, never dropped', async () => {
    const refusal = invalidParams('worker needs permission first');
    refusedForNow.add(refusal);
    const { agents: host, kept } = agents(refusal);
    const trail: string[] = [];
    const sent = await deliverSend(host as never, { sessionId: 'w', messagesWaiting: 0 }, false, 'Next step', (line) => void trail.push(line), { from: 'lead' }, 'send-1');
    expect(sent).toEqual({ delivery: 'queued-after-turn' });
    expect(kept).toEqual([{ text: 'Next step', key: 'send-1', from: 'lead' }]);
    expect(trail[0]).toBe('not typed: worker needs permission first; kept for after its turn');
  });

  it('is refused to its sender for anything else', async () => {
    const refusal = invalidParams('worker has a message typed at its prompt that was never sent: send or clear it first');
    const { agents: host, kept } = agents(refusal);
    await expect(deliverSend(host as never, { sessionId: 'w', messagesWaiting: 0 }, false, 'Next step', () => {}, {}, 'send-1')).rejects.toBe(refusal);
    expect(kept).toEqual([]);
  });
});
