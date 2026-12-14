import { describe, expect, it } from 'vitest';
import { pressText, readPress } from './press-message.ts';
import { readSender } from './sender-marker.ts';

const press = { id: '1a2b3c4d', pr: 'acme/shop#12', buttonId: 'ask-maya', findingId: null, label: 'Ask Maya', note: null };

describe('pressText', () => {
  it('names the button and the press, and asks for review_reply', () => {
    expect(pressText(press)).toBe(
      [
        '[agent-board] The user pressed "Ask Maya" on your review of acme/shop#12 (button ask-maya, press:1a2b3c4d).',
        'Do what the button asks, then answer with review_reply press:1a2b3c4d.',
      ].join('\n'),
    );
  });

  it('names the finding a finding button is on, and quotes the note', () => {
    expect(pressText({ ...press, findingId: 'f1', note: 'Check the "retry" path\nfirst' })).toBe(
      [
        '[agent-board] The user pressed "Ask Maya" on finding f1 of your review of acme/shop#12 (button ask-maya, press:1a2b3c4d).',
        'Note: "Check the \\"retry\\" path\\nfirst"',
        'Do what the button asks, then answer with review_reply press:1a2b3c4d.',
      ].join('\n'),
    );
  });

  it('keeps a label with quotes on its line', () => {
    expect(pressText({ ...press, label: 'Say "no"' }).split('\n')[0]).toContain('pressed "Say \\"no\\"" on');
  });
});

describe('readPress', () => {
  it('reads back what pressText wrote', () => {
    expect(readPress(pressText(press))).toEqual({ id: '1a2b3c4d', pr: 'acme/shop#12', buttonId: 'ask-maya', findingId: null, label: 'Ask Maya' });
    expect(readPress(pressText({ ...press, findingId: 'risk/f2', label: 'Say "no"', note: 'x' }))).toEqual({
      id: '1a2b3c4d',
      pr: 'acme/shop#12',
      buttonId: 'ask-maya',
      findingId: 'risk/f2',
      label: 'Say "no"',
    });
  });

  it('reads nothing from another notice or a message the user typed', () => {
    expect(readPress('[agent-board] The user ticked your steps “Ship” (item:1234)')).toBeUndefined();
    expect(readPress('The user pressed "Ask Maya" on your review of acme/shop#12 (button ask-maya, press:1a2b3c4d).')).toBeUndefined();
  });
});

describe('readSender', () => {
  it('reads a press as the user’s own message, never the board’s notice', () => {
    const read = readSender(pressText({ ...press, findingId: 'f1' }));
    expect(read.from).toBeUndefined();
    expect(read.press).toEqual({ id: '1a2b3c4d', pr: 'acme/shop#12', buttonId: 'ask-maya', findingId: 'f1', label: 'Ask Maya' });
  });
});
