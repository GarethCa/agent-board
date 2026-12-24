import { describe, expect, it } from 'vitest';
import { levelFrom } from './usage-pacing-setting';

describe('a usage level typed in Settings', () => {
  it('is a whole percent from 10 to 100, off when empty, and nothing else', () => {
    expect(['90', ' 90 % ', '10', '100'].map(levelFrom)).toEqual([90, 90, 10, 100]);
    expect(['', '  '].map(levelFrom)).toEqual([null, null]);
    expect(['9', '101', '85.5', '-90', 'most'].map(levelFrom)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});
