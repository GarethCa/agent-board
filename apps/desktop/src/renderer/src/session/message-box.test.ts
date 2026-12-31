import { createElement, type FormEvent, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { Composer } from './Composer';
import { createMessageBox, dropMessageBox, messageBoxOf } from './message-box';
import { sentMessages } from './sent-messages';

const agent = (sessionId: string, more: object = {}) => ({ sessionId, name: 'Ada', state: 'waiting', harness: 'claude', endedAt: null, reviewOf: null, subagents: [], ...more }) as unknown as Agent;
/** A box as it is first drawn, as each side the chat goes to draws one. */
const drawn = (of: Agent, keeps = true) => renderToStaticMarkup(createElement(Composer, { agent: of, onShowTerminal: undefined, keeps }));
/** Presses Send in a box as it is drawn now, which is then drawn no more. */
function pressSend(of: Agent) {
  let form: ReactElement<{ onSubmit(event: FormEvent): void }> | undefined;
  const Box = () => (form = Composer({ agent: of, onShowTerminal: undefined, keeps: true }) as typeof form);
  renderToStaticMarkup(createElement(Box));
  form?.props.onSubmit({ preventDefault: () => {} } as FormEvent);
}

afterEach(() => {
  vi.restoreAllMocks();
  dropMessageBox('ada');
  dropMessageBox('fern');
  vi.unstubAllGlobals();
});

describe('what the box of an agent’s chat holds', () => {
  test('its words and files are in the next one drawn for the agent, and in no other agent’s', () => {
    vi.stubGlobal('window', { agentBoard: { agents: { pathOfFile: () => '/me/plan.pdf' } } });
    expect(drawn(agent('ada'))).not.toContain('plan.pdf');
    messageBoxOf('ada').set({ text: 'Look at this' });
    messageBoxOf('ada').attachments.add([{ file: new File(['abc'], 'plan.pdf') }]);
    expect(drawn(agent('ada'))).toMatch(/<textarea[^>]*>Look at this<\/textarea>/);
    expect(drawn(agent('ada'))).toContain('title="plan.pdf"');
    expect(drawn(agent('fern'))).not.toMatch(/Look at this|plan\.pdf/);
  });

  test('a box on the board or in a panel keeps its own', () => {
    messageBoxOf('ada').set({ text: 'Look at this' });
    expect(drawn(agent('ada'), false)).not.toContain('Look at this');
  });

  test('a skill’s name half typed opens no list by itself where the box is drawn next', () => {
    messageBoxOf('ada').set({ text: '/rev' });
    expect(drawn(agent('ada'))).toMatch(/<textarea[^>]*aria-expanded="false"/);
  });

  test('an agent being woken for the message is still being woken there, so it can’t be sent twice', () => {
    const ended = agent('ada', { state: 'exited', endedAt: 1 });
    messageBoxOf('ada').set({ text: 'Go on' });
    expect(drawn(ended)).not.toContain('aria-busy="true"');
    messageBoxOf('ada').set({ waking: true });
    expect(drawn(ended)).toMatch(/aria-busy="true"[^>]*aria-label="Send"[^>]*aria-disabled="true"/);
  });

  test('an image still being copied as the chat moves is copied once, and ready in the box drawn next', async () => {
    let copied: (path: string) => void = () => {};
    const pasteImage = vi.fn(() => new Promise<string>((resolve) => (copied = resolve)));
    vi.stubGlobal('window', { agentBoard: { agents: { pasteImage, pathOfFile: () => '' } } });
    messageBoxOf('ada').attachments.add([{ file: new File(['abc'], 'shot.png', { type: 'image/png' }) }]);
    expect(drawn(agent('ada'))).toContain('Copying…');
    await vi.waitFor(() => expect(pasteImage).toHaveBeenCalled());
    copied('/kept/shot.png');
    await vi.waitFor(() => expect(messageBoxOf('ada').attachments.get()).toMatchObject([{ status: 'ready', path: '/kept/shot.png' }]));
    const next = drawn(agent('ada'));
    expect(next).toContain('shot.png');
    expect(next).not.toContain('Copying…');
    expect(pasteImage).toHaveBeenCalledOnce();
  });

  test.each([
    ['is gone from the box drawn next', undefined, ''],
    ['leaves what was typed since', 'Go on, then stop', 'Go on, then stop'],
  ])('a message sent as the chat moves goes once, and %s', async (_, typed, left) => {
    let up: (woke: object) => void = () => {};
    vi.stubGlobal('window', { agentBoard: { agents: { restart: () => new Promise((resolve) => (up = resolve)) } } });
    const send = vi.spyOn(sentMessages, 'send').mockResolvedValue(true);
    const ended = agent('ada', { state: 'exited', endedAt: 1 });
    messageBoxOf('ada').set({ text: 'Go on' });
    pressSend(ended);
    // The box drawn next can't send it again while its agent is woken.
    pressSend(ended);
    expect(send).not.toHaveBeenCalled();
    if (typed !== undefined) messageBoxOf('ada').set({ text: typed });
    up({ status: 'restarted', agent: ended });
    await vi.waitFor(() => expect(messageBoxOf('ada').get()).toEqual({ text: left, waking: false }));
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.slice(0, 2)).toEqual(['ada', 'Go on']);
  });

  test('it tells who shows it of each change', () => {
    const box = createMessageBox();
    const heard = vi.fn();
    const stop = box.subscribe(heard);
    box.set({ text: 'a' });
    stop();
    box.set({ text: 'ab' });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(box.get()).toEqual({ text: 'ab', waking: false });
  });
});
