import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { codeGutter, countFindings, findingCounts, quoteByline, SEVERITY_TONE, VERDICT_TONE } from './review-words';

describe('review colours', () => {
  it('colours a finding by its severity: blocker failed, major waiting, minor muted', () => {
    expect(SEVERITY_TONE).toEqual({ blocker: 'failed', major: 'waiting', minor: 'muted' });
  });

  it('colours a verdict: approve success, changes waiting, the others plain', () => {
    expect(VERDICT_TONE).toEqual({ approve: 'success', changes: 'waiting', comment: 'neutral', none: 'neutral' });
  });

  // The words pick a tone; app.css turns each tone into the board's token for it.
  const css = postcss.parse(readFileSync(join(__dirname, '../../app.css'), 'utf8'));
  const declsOf = (selector: string) => {
    const found: Record<string, string> = {};
    css.walkRules((rule) => {
      if (rule.selectors.includes(selector)) rule.walkDecls((decl) => void (found[decl.prop] = decl.value));
    });
    return found;
  };

  it.each([
    ['failed', 'background', 'var(--state-failed)'],
    ['waiting', 'background', 'var(--state-waiting-ink)'],
    ['muted', 'color', 'var(--muted)'],
  ])("draws a %s severity tag's %s in %s", (tone, prop, value) => {
    expect(declsOf(`.review-block-severity[data-tone='${tone}']`)[prop]).toBe(value);
  });

  it.each([
    ['success', 'var(--success)', 'var(--success-soft)'],
    ['waiting', 'var(--state-waiting-ink)', 'var(--state-waiting-soft)'],
  ])('draws a %s verdict in its colour on its soft fill', (tone, color, background) => {
    expect(declsOf(`.review-block-verdict[data-tone='${tone}']`)).toMatchObject({ color, background });
  });
});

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
