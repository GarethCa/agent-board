import { describe, expect, it } from 'vitest';
import { firstToResume, usagePauseText } from './usage-pause';

describe('what a paused queue or flow says', () => {
  it('says when it resumes: the time today, the day too on another, and neither when unknown', () => {
    const today = new Date();
    today.setHours(17, 40, 0, 0);
    expect(usagePauseText({ resumesAt: today.toISOString() })).toMatch(/^Paused for usage, resumes at \d+:40/);
    const later = new Date(today.getTime() + 2 * 86_400_000);
    expect(usagePauseText({ resumesAt: later.toISOString() })).toMatch(/^Paused for usage, resumes (?!at )\D+ \d+:40/);
    expect(usagePauseText({ resumesAt: null })).toBe('Paused for usage');
  });
});

describe('a queue several take from', () => {
  const at = (resumesAt: string | null) => ({ resumesAt });
  it('is paused only while each of them is, until the first resumes', () => {
    expect(firstToResume([at('2026-12-01T17:40:00.000Z'), null])).toBeNull();
    expect(firstToResume([])).toBeNull();
    expect(firstToResume([at(null), at('2026-12-01T19:00:00.000Z'), at('2026-12-01T17:40:00.000Z')])).toEqual(at('2026-12-01T17:40:00.000Z'));
    expect(firstToResume([at(null)])).toEqual(at(null));
  });
});
