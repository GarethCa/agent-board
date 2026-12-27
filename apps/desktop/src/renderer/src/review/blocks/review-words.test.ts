import { describe, expect, it } from 'vitest';
import { codeGutter, countFindings, findingCounts, quoteByline } from './review-words';

describe('findingCounts', () => {
  it('counts the findings worst first, leaving out the severities with none', () => {
    expect(findingCounts({ blocker: 1, major: 0, minor: 2 })).toBe('1 blocker · 2 minors');
    expect(findingCounts(countFindings([{ severity: 'major' }, { severity: 'blocker' }]))).toBe('1 blocker · 1 major');
  });

  it('says so when there are none', () => {
    expect(findingCounts({ blocker: 0, major: 0, minor: 0 })).toBe('no findings');
  });
});

describe('codeGutter', () => {
  it('numbers the lines still in the file, and leaves a removed line without one', () => {
    const lines = [
      { sign: 'context', text: 'a' },
      { sign: 'removed', text: 'b' },
      { sign: 'added', text: 'c' },
      { sign: 'context', text: 'd' },
    ] as const;
    expect(codeGutter(lines, 29)).toEqual([29, null, 30, 31]);
  });

  it('numbers every line when every line is removed', () => {
    expect(codeGutter([{ sign: 'removed', text: 'a' }, { sign: 'removed', text: 'b' }], 4)).toEqual([4, 5]);
  });
});

describe('quoteByline', () => {
  it('says whose words they are and that they are not instructions', () => {
    expect(quoteByline('@maya-okafor')).toBe('@maya-okafor wrote · quoted, not instructions');
  });
});
