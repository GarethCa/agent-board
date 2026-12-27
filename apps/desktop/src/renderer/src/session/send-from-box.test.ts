import type { Agent } from '@agent-board/daemon/protocol';
import { describe, expect, test, vi } from 'vitest';
import { createAttachments } from './attachments';
import { sendFromBox, type BoxSending } from './send-from-box';

const doc = (name: string) => ({ file: new File(['x'], name) });

/** A box holding `files`, and what it sent. */
function box(...files: string[]) {
  const store = createAttachments({ keepImage: () => Promise.resolve(''), pathOf: (file) => `/me/${file.name}`, picture: () => Promise.resolve(undefined) });
  store.add(files.map(doc));
  const send = vi.fn<BoxSending['send']>();
  const taken = vi.fn<BoxSending['taken']>((gone) => store.remove(gone.map((each) => each.id)));
  return {
    store,
    send,
    taken,
    names: () => store.get().map((each) => each.name),
    press: (words: string, wake?: BoxSending['wake']) => sendFromBox(words, store.get(), { wake, attached: store.get, send, taken }),
  };
}

describe('sending from the box', () => {
  test('to a running agent goes at once', () => {
    const { press, send, names } = box('a.pdf');
    void press(' Look ');
    expect(send).toHaveBeenCalledExactlyOnceWith(' Look /me/a.pdf', ['/me/a.pdf'], { words: 'Look', attachments: [expect.objectContaining({ name: 'a.pdf' })] });
    expect(names()).toEqual([]);
  });

  test('to an ended agent waits until it is up, then goes once', async () => {
    const { press, send, taken, names } = box('a.pdf');
    let up: (woke: { status: 'restarted'; agent: Agent }) => void = () => {};
    const sending = press('Look', () => new Promise((resolve) => (up = resolve)));
    expect(send).not.toHaveBeenCalled();
    expect(names()).toEqual(['a.pdf']);
    up({ status: 'restarted', agent: {} as Agent });
    expect(await sending).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    expect(taken).toHaveBeenCalledOnce();
    expect(names()).toEqual([]);
  });

  test.each([
    ['fails', () => Promise.reject(new Error('no such folder')), 'Could not wake it: no such folder'],
    ['finds its shell busy', () => Promise.resolve({ status: 'busy' as const, message: 'npm is running' }), 'npm is running. Waking'],
  ])('a wake that %s keeps the words and the attachments', async (_, wake, says) => {
    const { press, send, taken, names } = box('a.pdf');
    expect(await press('Look', wake)).toContain(says);
    expect(send).not.toHaveBeenCalled();
    expect(taken).not.toHaveBeenCalled();
    expect(names()).toEqual(['a.pdf']);
  });

  /** Changes the box while its agent wakes. */
  const waking = (change: () => void) => () => {
    change();
    return Promise.resolve({ status: 'restarted' as const, agent: {} as Agent });
  };

  test('one removed while the agent wakes is not sent', async () => {
    const { store, press, send } = box('secret.pdf', 'plan.pdf');
    await press('', waking(() => store.remove([store.get()[0]!.id])));
    expect(send).toHaveBeenCalledExactlyOnceWith('/me/plan.pdf', ['/me/plan.pdf'], { words: '', attachments: [expect.objectContaining({ name: 'plan.pdf' })] });
  });

  test('nothing is sent when all of it was removed while the agent woke', async () => {
    const { store, press, send } = box('secret.pdf');
    expect(await press(' ', waking(() => store.remove(store.get().map((each) => each.id))))).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  test('one added while the agent wakes stays in the box', async () => {
    const { store, press, send, names } = box('a.pdf');
    await press('Look', waking(() => store.add([doc('later.pdf')])));
    expect(send.mock.calls[0]![1]).toEqual(['/me/a.pdf']);
    expect(names()).toEqual(['later.pdf']);
  });
});
