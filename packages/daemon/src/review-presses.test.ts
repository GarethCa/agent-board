import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MAX_PRESS_NOTE, MAX_PRESS_REPLY, type Agent, type ReviewPress } from './protocol.ts';
import { createReviewPageStore, reviewFor } from './review-page.ts';
import type { AfterTurn, Answered } from './deliveries.ts';
import { createReviewPresses, pressSender, type PressDelivery } from './review-presses.ts';
import { RpcMethodError } from './rpc.ts';

const finding = {
  id: 'f1',
  severity: 'blocker',
  title: 'Retry can bill twice',
  file: 'src/pay.ts',
  line: 12,
  why: 'The retry has no idempotency key, so a timeout bills the card again.',
  buttons: [{ id: 'ask-maya', label: 'Ask Maya' }],
};

const page = {
  verdict: 'changes',
  tabs: [{ name: 'Findings', icon: 'bug', blocks: [{ kind: 'findings', items: [finding] }] }],
  buttons: [
    { id: 'approve', label: 'Approve', primary: true },
    { id: 'request', label: 'Request changes' },
  ],
};

interface Sent {
  sessionId: string;
  text: string;
  settled: (delivered: boolean) => void;
}

type Delivered = Awaited<ReturnType<PressDelivery['send']>>;

/**
 * A store with one review page, and presses on it whose sends land in `sent`, typed (`sent`) unless `delivery` says so;
 * `check` refuses before any send, where it throws.
 */
function setup(delivery: (sent: Sent) => Delivered = () => 'sent', check: () => void = () => {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE agent_records (session_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
    recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), deleted_at TEXT, PRIMARY KEY (session_id, kind, key))`);
  const reviews = createReviewPageStore(db);
  reviews.put('s', 'acme/shop#12', reviewFor('/', page));
  const sent: Sent[] = [];
  const send: PressDelivery = {
    check,
    async send(sessionId, text, settled) {
      const one = { sessionId, text, settled };
      sent.push(one);
      return delivery(one);
    },
  };
  let ids = 0;
  const presses = createReviewPresses({
    reviews,
    send,
    now: () => new Date('2026-12-01T10:00:00.000Z'),
    newId: () => (ids += 1).toString(16).padStart(8, '0'),
  });
  const pressesOf = () => reviews.get('s', 'acme/shop#12')!.presses;
  return { reviews, presses, sent, pressesOf };
}

const refusal = async (promise: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    expect(error).toBeInstanceOf(RpcMethodError);
    return (error as Error).message;
  }
  throw new Error('not refused');
};

describe('a press of a review page’s button', () => {
  it('sends the agent its button, finding and note, never the page’s text, and keeps the press on the page', async () => {
    const { presses, sent, pressesOf } = setup();
    const press = await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'ask-maya', findingId: 'f1', note: '  Is the key\u202E per order?  ' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.sessionId).toBe('s');
    expect(sent[0]!.text).toBe(
      [
        '[agent-board] The user pressed "Ask Maya" on finding f1 of your review of acme/shop#12 (button ask-maya, press:00000001).',
        'Note: "Is the key per order?"',
        'Do what the button asks, then answer with review_reply press:00000001.',
      ].join('\n'),
    );
    expect(sent[0]!.text).not.toContain('Retry can bill twice');
    expect(sent[0]!.text).not.toContain('idempotency');
    const kept: ReviewPress = {
      id: '00000001',
      buttonId: 'ask-maya',
      findingId: 'f1',
      label: 'Ask Maya',
      note: 'Is the key per order?',
      state: 'sent',
      at: '2026-12-01T10:00:00.000Z',
      reply: null,
    };
    expect(press).toEqual(kept);
    expect(pressesOf()).toEqual([kept]);
  });

  it('sends a tab foot’s button with no finding, and no note when none is given', async () => {
    const { presses, sent } = setup();
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve', note: '  ' });
    expect(sent[0]!.text).toBe(
      [
        '[agent-board] The user pressed "Approve" on your review of acme/shop#12 (button approve, press:00000001).',
        'Do what the button asks, then answer with review_reply press:00000001.',
      ].join('\n'),
    );
  });

  it(`refuses a note past ${MAX_PRESS_NOTE} characters, a button the page doesn't have, and a page it doesn't have`, async () => {
    const { presses, sent } = setup();
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve', note: 'x'.repeat(MAX_PRESS_NOTE + 1) }))).toMatch(
      `at most ${MAX_PRESS_NOTE}`,
    );
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'ask-maya' }))).toMatch('no button ask-maya');
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve', findingId: 'f1' }))).toMatch('no button approve');
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'ask-maya', findingId: 'f9' }))).toMatch('no finding f9');
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#13', buttonId: 'approve' }))).toMatch('no review page of acme/shop#13');
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12' }))).toMatch('buttonId');
    expect(sent).toEqual([]);
  });

  it('is kept as queued while a busy agent’s turn runs, then sent once a turn starts on it', async () => {
    const { presses, sent, pressesOf } = setup(() => 'queued');
    const press = await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    expect(press.state).toBe('queued');
    expect(pressesOf()[0]!.state).toBe('queued');
    sent[0]!.settled(true);
    expect(pressesOf()[0]!.state).toBe('sent');
  });

  it('is no answer when what was queued never reaches the agent, and may be pressed again', async () => {
    const { presses, sent, pressesOf } = setup(() => 'queued');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    sent[0]!.settled(false);
    expect(pressesOf()[0]!.state).toBe('no-answer');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    expect(pressesOf().map((press) => press.state)).toEqual(['no-answer', 'queued']);
  });

  it('keeps a note’s line breaks, cleaned as a page’s text is', async () => {
    const { presses, pressesOf } = setup();
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve', note: 'One\r\nTwo\u0007 \u2066three' });
    expect(pressesOf()[0]!.note).toBe('One\nTwo three');
  });

  it('is refused before it is kept or sent when the agent can take no message (an ended one), with its reason', async () => {
    const { presses, sent, pressesOf, reviews } = setup(undefined, () => {
      throw new RpcMethodError(-32602, 'Maya has ended');
    });
    const seen: number[] = [];
    const updatePresses = reviews.updatePresses.bind(reviews);
    reviews.updatePresses = (...args) => {
      seen.push(1);
      return updatePresses(...args);
    };
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' }))).toBe('Maya has ended');
    expect(sent).toEqual([]);
    expect(seen).toEqual([]);
    expect(pressesOf()).toEqual([]);
  });

  it('is kept with no record of it when the send itself throws, with its reason', async () => {
    const { presses, pressesOf } = setup(() => {
      throw new RpcMethodError(-32602, 'Maya has ended');
    });
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' }))).toBe('Maya has ended');
    expect(pressesOf()).toEqual([]);
  });

  it('is refused when it was typed at the agent’s prompt but not sent: no answer, and may be pressed again or still answered', async () => {
    const { presses, pressesOf } = setup(() => ({ unsent: 'the prompt held a draft' }));
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' }))).toBe(
      'the press was typed at its prompt but not sent (the prompt held a draft)',
    );
    expect(pressesOf().map((press) => press.state)).toEqual(['no-answer']);
    presses.reply('s', { press: '00000001', text: 'Approved.', ok: true });
    expect(pressesOf()[0]!.state).toBe('answered');
  });

  it('refuses a second press of the same button while one is still sent or queued, but not of another', async () => {
    const { presses, pressesOf } = setup();
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' }))).toMatch('"Approve" was pressed and is still sent');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'request' });
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'ask-maya', findingId: 'f1' });
    expect(pressesOf()).toHaveLength(3);
  });

  it('is no answer once a turn on it ends with no reply, and may be pressed again', async () => {
    const { presses, pressesOf } = setup();
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    presses.turnEnded('other');
    expect(pressesOf()[0]!.state).toBe('sent');
    presses.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('no-answer');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    expect(pressesOf().map((press) => press.state)).toEqual(['no-answer', 'sent']);
  });

  it('typed into a turn under way, or held behind a first prompt, is queued until that turn ends and no answer only at the next', async () => {
    const { presses, pressesOf } = setup(() => 'held');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    expect(pressesOf()[0]!.state).toBe('queued');
    expect(await refusal(presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' }))).toMatch('still queued');
    presses.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('sent');
    presses.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('no-answer');
  });

  it('leaves a queued press alone as a turn ends: it waits for the next', async () => {
    const { presses, pressesOf } = setup(() => 'queued');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    presses.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('queued');
  });

  it('that was queued as the daemon stopped stays queued as it starts again, its queue being kept, until the agent’s next turn ends', async () => {
    const { reviews, presses, pressesOf } = setup(() => 'queued');
    await presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    const again = createReviewPresses({ reviews, send: { check: () => {}, send: async () => 'sent' } });
    again.queuedAcrossRestart();
    expect(pressesOf()[0]!.state).toBe('queued');
    expect(await refusal(again.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' }))).toMatch('still queued');
    again.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('sent');
    again.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('no-answer');
  });
});

describe('review_reply', () => {
  const pressed = async (delivery?: () => Delivered) => {
    const setUp = setup(delivery);
    await setUp.presses.press({ sessionId: 's', pr: 'acme/shop#12', buttonId: 'approve' });
    return setUp;
  };

  it('answers the press with a line, a link and how it went', async () => {
    const { presses, pressesOf } = await pressed();
    const reply = presses.reply('s', { press: 'press:00000001', text: ' Approved on GitHub. ', link: 'https://github.com/acme/shop/pull/12#pullrequestreview-1', ok: true });
    const answered = {
      state: 'answered',
      reply: { text: 'Approved on GitHub.', link: 'https://github.com/acme/shop/pull/12#pullrequestreview-1', ok: true, at: '2026-12-01T10:00:00.000Z' },
    };
    expect(reply).toMatchObject(answered);
    expect(pressesOf()[0]).toMatchObject(answered);
  });

  it('takes a bare press id, no link, and a press that had no answer', async () => {
    const { presses, pressesOf } = await pressed();
    presses.turnEnded('s');
    presses.reply('s', { press: '00000001', text: 'Could not: CI is red.', ok: false });
    expect(pressesOf()[0]).toMatchObject({ state: 'answered', reply: { text: 'Could not: CI is red.', link: null, ok: false } });
  });

  it('keeps an answer through the turn’s end', async () => {
    const { presses, pressesOf } = await pressed();
    presses.reply('s', { press: '00000001', text: 'Done.', ok: true });
    presses.turnEnded('s');
    expect(pressesOf()[0]!.state).toBe('answered');
  });

  it(`refuses a line past ${MAX_PRESS_REPLY} characters or none, a link off GitHub, and no ok`, async () => {
    const { presses } = await pressed();
    const reply = (fields: Record<string, unknown>) => () => presses.reply('s', { press: '00000001', text: 'Done.', ok: true, ...fields });
    expect(await refusal(reply({ text: 'x'.repeat(MAX_PRESS_REPLY + 1) }))).toMatch(`at most ${MAX_PRESS_REPLY}`);
    expect(await refusal(reply({ text: '  ' }))).toMatch('text');
    for (const link of ['http://github.com/acme/shop/pull/12', 'https://github.com.evil.example/x', 'https://octocat:@github.com/x', 'https://example.com', 'github.com/x']) {
      expect(await refusal(reply({ link }))).toMatch('https://github.com/');
    }
    expect(await refusal(reply({ ok: undefined }))).toMatch('ok');
  });

  it('refuses a press the caller has no review page with, one it never had, and one answered', async () => {
    const { presses } = await pressed();
    expect(await refusal(() => presses.reply('t', { press: '00000001', text: 'Done.', ok: true }))).toMatch('no press 00000001');
    expect(await refusal(() => presses.reply('s', { press: '0000ffff', text: 'Done.', ok: true }))).toMatch('no press 0000ffff');
    expect(await refusal(() => presses.reply('s', { press: 'press:nope', text: 'Done.', ok: true }))).toMatch('press:');
    presses.reply('s', { press: '00000001', text: 'Done.', ok: true });
    expect(await refusal(() => presses.reply('s', { press: '00000001', text: 'Again.', ok: true }))).toMatch('already answered');
  });
});

describe('a press’s send', () => {
  const agent = (fields: Partial<Agent> = {}) =>
    ({ sessionId: 's', name: 'Maya', endedAt: null, state: 'idle', permissions: [], messagesWaiting: 0, ask: null, removeAsk: null, plan: null, ...fields }) as Agent;
  const host = (to: Agent | undefined, typing = false) => {
    const answered: string[] = [];
    const queued: AfterTurn[] = [];
    const answers: { answer: Answered } = { answer: { queued: false } };
    const sender = pressSender({
      get: () => to,
      answer: async (_sessionId, text) => {
        answered.push(text);
        return answers.answer;
      },
      queueAfterTurn: (_sessionId, item) => {
        queued.push(item);
        return {};
      },
      userTyping: () => typing,
      sendTrail: () => () => {},
    });
    const send = (sessionId: string, text: string, settled: (started: boolean) => void) => sender.send(sessionId, text, settled);
    return { send, sender, answered, queued, answers };
  };

  it('is typed at once at an agent between turns, and wakes a paused one', async () => {
    for (const state of ['idle', 'hibernated'] as const) {
      const { send, answered, queued } = host(agent({ state }));
      expect(await send('s', 'press', () => {})).toBe('sent');
      expect(answered).toEqual(['press']);
      expect(queued).toEqual([]);
    }
  });

  it('is held when typed into a turn under way or behind a first prompt, and is not sent when typed but no turn started on it', async () => {
    const { send, answers } = host(agent());
    answers.answer = { queued: false, inTurn: true };
    expect(await send('s', 'press', () => {})).toBe('held');
    answers.answer = { queued: true };
    expect(await send('s', 'press', () => {})).toBe('held');
    answers.answer = { queued: false, woken: true };
    expect(await send('s', 'press', () => {})).toBe('sent');
    answers.answer = { queued: false, unsent: 'the prompt held a draft' };
    expect(await send('s', 'press', () => {})).toEqual({ unsent: 'the prompt held a draft' });
  });

  it('is kept when the user starts typing as it waits its turn to be typed', async () => {
    const { send, queued, answers } = host(agent());
    answers.answer = { userTyping: true };
    expect(await send('s', 'press', () => {})).toBe('queued');
    expect(queued.map((item) => item.text)).toEqual(['press']);
  });

  it('is kept until a busy agent’s turn ends, or the user stops typing at its prompt, and says when a turn starts on it', async () => {
    for (const [to, typing] of [
      [agent({ state: 'running' }), false],
      [agent({ messagesWaiting: 1 }), false],
      [agent(), true],
    ] as const) {
      const { send, answered, queued } = host(to, typing);
      const settled: boolean[] = [];
      expect(await send('s', 'press', (delivered) => settled.push(delivered))).toBe('queued');
      expect(answered).toEqual([]);
      expect(queued.map((item) => item.text)).toEqual(['press']);
      // Not typed yet, or kept in the store as the daemon shuts down: it still waits, and nothing is heard.
      queued[0]!.settled(false, 'not typed, still waiting: it is at work', true);
      expect(settled).toEqual([]);
      queued[0]!.settled(true);
      expect(settled).toEqual([true]);
    }
  });

  it('is refused for an ended agent, one waiting on the user, and none', async () => {
    expect(await refusal(host(agent({ endedAt: '2026-12-01T09:00:00.000Z', state: 'done' })).send('s', 'press', () => {}))).toBe(
      "the press can't be sent: Maya has ended",
    );
    expect(await refusal(() => host(agent({ endedAt: '2026-12-01T09:00:00.000Z', state: 'done' })).sender.check('s'))).toBe(
      "the press can't be sent: Maya has ended",
    );
    expect(await refusal(() => host(undefined).sender.check('s'))).toMatch('no agent s');
    expect(await refusal(host(agent({ state: 'needs-permission' })).send('s', 'press', () => {}))).toMatch("needs the user's permission");
    expect(await refusal(host(undefined).send('s', 'press', () => {}))).toMatch('no agent s');
  });
});
