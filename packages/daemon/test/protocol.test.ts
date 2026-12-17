import { describe, expect, it } from 'vitest';
import { continuesOnCredits, effortOn, effortRefusal, effortsFor, envPair, FIXED_MODELS, launchSettingNames, lineSplitter, normalisedAngle, parseRole, roleLabel, validZoneFillOpacity, ZONE_COLOR_NAMES, ZONE_COLORS, type HarnessModels } from '../src/protocol.ts';

function split(chunks: string[], maxLength?: number) {
  const lines: string[] = [];
  const feed = lineSplitter((line) => lines.push(line), maxLength);
  const accepted = chunks.map((chunk) => feed(chunk));
  return { lines, accepted };
}

describe('lineSplitter', () => {
  it('reassembles lines split across chunks and splits several lines in one chunk', () => {
    expect(split(['{"a":', '1}\n{"b"', ':2}\n{"c":3}\n']).lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });

  it('holds a trailing partial line until its newline arrives', () => {
    expect(split(['one\ntw']).lines).toEqual(['one']);
    expect(split(['one\ntw', 'o\n']).lines).toEqual(['one', 'two']);
  });

  it('skips blank lines', () => {
    expect(split(['\n\none\n  \n']).lines).toEqual(['one']);
  });

  it('reports an unfinished line that has grown past the limit', () => {
    expect(split(['12345', '678'], 6).accepted).toEqual([true, false]);
    expect(split(['12345\n', '678'], 6).accepted).toEqual([true, true]);
  });
});

describe('zone colours', () => {
  it('each have a name, and no two share one', () => {
    const names = ZONE_COLORS.map((color) => ZONE_COLOR_NAMES[color]);
    expect(names.every((name) => typeof name === 'string' && name !== '')).toBe(true);
    expect(new Set(names).size).toBe(ZONE_COLORS.length);
  });

  it('are 16 distinct #rrggbb colours, with the original eight first so existing zones keep theirs', () => {
    expect(ZONE_COLORS).toHaveLength(16);
    expect(new Set(ZONE_COLORS).size).toBe(16);
    expect(ZONE_COLORS.every((color) => /^#[0-9a-f]{6}$/.test(color))).toBe(true);
    expect(ZONE_COLORS.slice(0, 8)).toEqual(['#4c6ef5', '#12b886', '#f59f00', '#e64980', '#7950f2', '#15aabf', '#fa5252', '#82c91e']);
    expect(ZONE_COLORS.slice(8).map((color) => ZONE_COLOR_NAMES[color])).toEqual([
      'Orange', 'Green', 'Grape', 'Yellow', 'Sky', 'Brown', 'Periwinkle', 'Graphite',
    ]);
  });
});

describe('validZoneFillOpacity', () => {
  it('takes whole percents from 0 to 40 in steps of 2, and nothing else', () => {
    expect([0, 2, 8, 40].every(validZoneFillOpacity)).toBe(true);
    expect([-2, 1, 7, 42, 8.5, Number.NaN, '8', null, undefined].some(validZoneFillOpacity)).toBe(false);
  });
});

describe('normalisedAngle', () => {
  it('keeps an angle in [-180, 180), with no -0', () => {
    expect(normalisedAngle(190)).toBe(-170);
    expect(normalisedAngle(-190)).toBe(170);
    expect(normalisedAngle(180)).toBe(-180);
    expect(normalisedAngle(720)).toBe(0);
    expect(Object.is(normalisedAngle(-360), 0)).toBe(true);
  });
});

describe('parseRole', () => {
  it('reads a built-in role by its name, in any case, with no name of its own', () => {
    expect(parseRole('reviewer')).toEqual({ role: 'reviewer', name: null });
    expect(parseRole(' Follow-Up-Reviewer ')).toEqual({ role: 'follow-up-reviewer', name: null });
    expect(parseRole('custom')).toEqual({ role: 'custom', name: null });
  });

  it('reads any other name as a custom role with that name, trimmed and with its spaces kept single', () => {
    expect(parseRole('designer')).toEqual({ role: 'custom', name: 'designer' });
    expect(parseRole('  release   prep ')).toEqual({ role: 'custom', name: 'release prep' });
  });

  it('refuses an empty name, one over 24 characters, or one with control characters', () => {
    expect(parseRole('   ')).toEqual({ error: 'a role needs a name' });
    expect(parseRole('a'.repeat(24))).toEqual({ role: 'custom', name: 'a'.repeat(24) });
    expect(parseRole('a'.repeat(25))).toEqual({ error: 'a role name is at most 24 characters' });
    expect(parseRole('design\u001b[31mer')).toEqual({ error: 'a role name has no control characters' });
    expect(parseRole('two\nlines')).toEqual({ error: 'a role name has no control characters' });
  });

  it('refuses format and bidi characters, which could hide or reorder what a badge shows', () => {
    for (const hidden of ['\u202e', '\u200b', '\u2028', '\u2029', '\ufeff', '\u2066', '\t']) {
      expect(parseRole(`design${hidden}er`)).toEqual({ error: 'a role name has no control characters' });
    }
    expect(parseRole('Élan')).toEqual({ role: 'custom', name: 'Élan' });
  });
});

describe('roleLabel', () => {
  it('names a custom role by its name, else by the role', () => {
    expect(roleLabel({ role: 'custom', roleName: 'designer' })).toBe('designer');
    expect(roleLabel({ role: 'custom', roleName: null })).toBe('custom');
    expect(roleLabel({ role: 'reviewer', roleName: null })).toBe('reviewer');
    expect(roleLabel({ role: null, roleName: null })).toBeNull();
  });
});

describe('continuesOnCredits', () => {
  it('offers Continue on credits only to a live Claude agent its usage limit stopped', () => {
    expect(continuesOnCredits({ harness: 'claude', state: 'rate-limited', endedAt: null })).toBe(true);
    expect(continuesOnCredits({ harness: 'codex', state: 'rate-limited', endedAt: null })).toBe(false);
    expect(continuesOnCredits({ harness: 'claude', state: 'waiting', endedAt: null })).toBe(false);
    expect(continuesOnCredits({ harness: 'claude', state: 'rate-limited', endedAt: '2026-10-23T10:00:00Z' })).toBe(false);
  });
});

describe('envPair', () => {
  it('reads the name before the first = and keeps all after it, spaces too', () => {
    expect(envPair('A=x=y ')).toEqual({ name: 'A', value: 'x=y ' });
    expect(envPair('A=')).toEqual({ name: 'A', value: '' });
  });

  it('is nothing without an =, or with a name a shell refuses', () => {
    expect(envPair('A')).toBeUndefined();
    expect(envPair('=1')).toBeUndefined();
    expect(envPair('A =1')).toBeUndefined();
    expect(envPair('1A=1')).toBeUndefined();
  });
});

describe('launchSettingNames', () => {
  it('names the env vars and settings, never their values', () => {
    expect(launchSettingNames({ env: ['A', 'B'], settings: ['outputStyle'] })).toBe('env A, B; settings outputStyle');
    expect(launchSettingNames({ env: [], settings: ['outputStyle'] })).toBe('settings outputStyle');
  });

  it('is nothing for none', () => {
    expect(launchSettingNames(null)).toBeUndefined();
    expect(launchSettingNames({ env: [], settings: [] })).toBeUndefined();
  });
});

describe('the efforts a model takes', () => {
  const models: HarnessModels = {
    ...FIXED_MODELS,
    codex: {
      models: [
        { name: 'gpt-deep', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
        { name: 'gpt-narrow', efforts: ['medium', 'high'] },
      ],
      efforts: ['medium', 'high'],
    },
  };

  it('are its own where it is listed, else the ones its harness takes with any', () => {
    expect(effortsFor(models, 'codex', 'gpt-deep')).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    expect(effortsFor(models, 'codex', 'gpt-typed')).toEqual(['medium', 'high']);
    expect(effortsFor(models, 'codex', null)).toEqual(['medium', 'high']);
    expect(effortsFor(models, 'claude', 'opus')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('keeps one the model takes, and lowers one it does not to the highest it takes, or raises it to its lowest', () => {
    expect(effortOn(models, 'codex', 'gpt-deep', 'ultra')).toBe('ultra');
    expect(effortOn(models, 'codex', 'gpt-narrow', 'ultra')).toBe('high');
    expect(effortOn(models, 'codex', 'gpt-narrow', 'low')).toBe('medium');
    expect(effortOn(models, 'codex', null, null)).toBeNull();
    expect(effortOn(FIXED_MODELS, 'codex', null, 'max')).toBe('xhigh');
  });

  it('refuses one it does not take, naming the ones it does', () => {
    expect(effortRefusal(models, 'codex', 'gpt-deep', 'ultra')).toBeUndefined();
    expect(effortRefusal(models, 'codex', 'gpt-narrow', 'max')).toBe("Codex's gpt-narrow takes a reasoning effort of medium or high");
    expect(effortRefusal(FIXED_MODELS, 'claude', null, 'ultra')).toBe('Claude takes a reasoning effort of low, medium, high, xhigh or max');
  });
});
