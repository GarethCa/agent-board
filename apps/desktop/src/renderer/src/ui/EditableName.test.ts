import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The three hooks a name field's state uses, kept from one draw to the next, as no test here has a DOM to draw it in. */
const hooks = vi.hoisted(() => {
  const kept: unknown[] = [];
  let at = 0;
  let effects: (() => void)[] = [];
  const keep = <T,>(first: T) => {
    const slot = at++;
    if (!(slot in kept)) kept[slot] = first;
    return slot;
  };
  return {
    reset: () => void (kept.length = 0),
    /** Draws once: runs `hook`, then the effects whose dependencies changed. */
    draw<T>(hook: () => T): T {
      at = 0;
      effects = [];
      const drawn = hook();
      for (const effect of effects) effect();
      return drawn;
    },
    useState(first: unknown) {
      const slot = keep(first);
      return [kept[slot], (next: unknown) => void (kept[slot] = next)];
    },
    useRef: (first: unknown) => kept[keep({ current: first })],
    useEffect(effect: () => void, deps: readonly unknown[]) {
      const slot = keep<readonly unknown[] | undefined>(undefined);
      const before = kept[slot] as readonly unknown[] | undefined;
      if (before === undefined || deps.some((dep, index) => dep !== before[index])) effects.push(effect);
      kept[slot] = deps;
    },
  };
});
vi.mock('react', async (original) => ({ ...(await original<object>()), useState: hooks.useState, useRef: hooks.useRef, useEffect: hooks.useEffect }));

const { nameToSave, useRenaming } = await import('./EditableName');

describe('what a name field saves as it closes', () => {
  it('the name typed, trimmed', () => {
    expect(nameToSave('  logs ', 'sh', false)).toBe('logs');
  });

  it('nothing when the text is what the field opened with, whatever the name has become since', () => {
    expect(nameToSave('example.com', 'example.com', true)).toBeUndefined();
    expect(nameToSave(' example.com ', 'example.com', true)).toBeUndefined();
  });

  it('a blank name only where one can be cleared', () => {
    expect(nameToSave('  ', 'sh', false)).toBeUndefined();
    expect(nameToSave('  ', 'sh', true)).toBe('');
    expect(nameToSave('', '', true)).toBeUndefined();
  });
});

describe('a name that changes while its field is open', () => {
  const save = vi.fn();
  const draw = (name: string) => hooks.draw(() => useRenaming(name, save, true));

  /** Opens the field on a page's address, which then moves on under it. */
  const movedOn = () => {
    draw('example.com').start();
    draw('example.com');
    return draw('login.example.org');
  };

  beforeEach(() => {
    hooks.reset();
    save.mockClear();
  });

  it('is not saved over by a field nobody typed in', () => {
    const renaming = movedOn();
    expect(renaming.editing).toBe(true);
    renaming.commit('example.com');
    expect(save).not.toHaveBeenCalled();
    expect(draw('login.example.org').editing).toBe(false);
  });

  it('is saved over by a name typed', () => {
    movedOn().commit('Docs');
    expect(save.mock.calls).toEqual([['Docs']]);
  });

  it('is what the field opens with next time', () => {
    movedOn().cancel();
    draw('login.example.org').start();
    draw('login.example.org').commit('login.example.org');
    expect(save).not.toHaveBeenCalled();
  });
});
