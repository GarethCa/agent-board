import { describe, expect, it } from 'vitest';
import { ago, cutText, errorMessage, firstLine, lastLine, listed, oneLine, plural, tildify } from '../src/text-words.ts';

describe('a text on one line', () => {
  it('is all of it, or its first or last line with words on it', () => {
    const text = ' \n  the first \r\n\n the \t last \n ';
    expect([oneLine(text), firstLine(text), lastLine(text)]).toEqual(['the first the last', 'the first', 'the \t last']);
    expect([oneLine(' \n'), firstLine(' \n'), lastLine('')]).toEqual(['', '', '']);
  });
});

describe('listed', () => {
  it('joins names with commas and a last and', () => {
    expect([[], ['a'], ['a', 'b'], ['a', 'b', 'c']].map(listed)).toEqual(['', 'a', 'a and b', 'a, b and c']);
  });
});

describe('errorMessage', () => {
  it("is an error's message, or a thrown value in words", () => {
    expect([new Error('no such file'), 'timed out', undefined].map(errorMessage)).toEqual(['no such file', 'timed out', 'undefined']);
  });
});

describe('plural', () => {
  it('adds an s except for one', () => {
    expect([0, 1, 2].map((n) => plural(n, 'task'))).toEqual(['0 tasks', '1 task', '2 tasks']);
  });
  it('takes an irregular plural', () => {
    expect([1, 2].map((n) => plural(n, 'entry', 'entries'))).toEqual(['1 entry', '2 entries']);
  });
});

describe('ago', () => {
  const now = Date.parse('2026-11-20T12:00:00Z');
  const at = (ms: number) => new Date(now - ms).toISOString();
  const MIN = 60_000;
  const H = 60 * MIN;
  const D = 24 * H;
  const cases: [string, number, string, string, string][] = [
    ['under a minute', 59_000, 'just now', 'now', 'now'],
    ['a minute', MIN, '1 min ago', '1 min ago', '1 min'],
    ['59 minutes', 59 * MIN + 59_000, '59 min ago', '59 min ago', '59 min'],
    ['an hour', H, '1 h ago', '1 h ago', '1 h'],
    ['23 hours', 23 * H + 59 * MIN, '23 h ago', '23 h ago', '23 h'],
    ['a day', D, '1 d ago', '1 day ago', '1 d'],
    ['three days', 3 * D + H, '3 d ago', '3 days ago', '3 d'],
    ['the future', -5 * MIN, 'just now', 'now', 'now'],
  ];
  it.each(cases)('%s', (_name, ms, inbox, device, short) => {
    expect([ago(at(ms), now, 'inbox'), ago(at(ms), now, 'device'), ago(at(ms), now, 'short')]).toEqual([inbox, device, short]);
  });
});

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('cutText', () => {
  it('leaves text that fits as it is', () => {
    expect(cutText('done', 4)).toBe('done');
  });

  it('cuts longer text short with an ellipsis, at most the length given', () => {
    expect(cutText('arrange the crew', 8)).toBe('arrange…');
  });

  it('never splits an emoji, even where a cut by UTF-16 units would land inside it', () => {
    // '🤖' is two UTF-16 units: a cut at 6 units would keep its first half.
    const cut = cutText('note 🤖 lead · 23:15', 7);
    expect(cut).toBe('note 🤖…');
    expect(JSON.stringify(cut)).not.toMatch(/\\ud8/);
    expect(loneSurrogate.test(cutText('🤖🤖🤖🤖', 3))).toBe(false);
  });

  it('keeps a family or flag emoji whole: one character as the reader sees it', () => {
    expect(cutText('👨‍👩‍👧 and 🇬🇧 here', 3)).toBe('👨‍👩‍👧…');
    expect(cutText('ab🇬🇧cd', 4)).toBe('ab🇬🇧…');
  });
});

describe('tildify', () => {
  it('writes the home folder as ~', () => {
    expect(tildify('/Users/g', '/Users/g')).toBe('~');
    expect(tildify('/Users/g/code/x', '/Users/g')).toBe('~/code/x');
    expect(tildify('/Users/gx/code', '/Users/g')).toBe('/Users/gx/code');
    expect(tildify('/tmp', undefined)).toBe('/tmp');
  });
});
