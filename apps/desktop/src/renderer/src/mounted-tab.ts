// For tests, which have no page to mount on: a tab drawn as a plain function, its hooks kept from one draw to the next as
// React keeps them while it is mounted. A test mocks `react` with `hooks`, and presses what it finds in what was drawn.
import type { ReactElement, ReactNode } from 'react';

interface Effect {
  run: () => unknown;
  deps: readonly unknown[] | undefined;
  undo?: unknown;
}

interface Mounted {
  slots: unknown[];
  effects: Effect[];
  dirty: boolean;
}

let mounted: Mounted;
let at = 0;

function slot<T>(first: () => T): { value: T } {
  const own = mounted;
  const index = at++;
  own.slots[index] ??= { value: first() };
  return own.slots[index] as { value: T };
}

const same = (one: readonly unknown[] | undefined, other: readonly unknown[] | undefined) =>
  one !== undefined && other !== undefined && one.length === other.length && one.every((dep, index) => Object.is(dep, other[index]));

const undo = (effect: Effect) => {
  if (typeof effect.undo === 'function') (effect.undo as () => void)();
  effect.undo = undefined;
};

function useEffect(run: () => unknown, deps?: readonly unknown[]): void {
  const kept = slot<Effect>(() => {
    const effect = { run: () => undefined, deps: undefined };
    mounted.effects.push(effect);
    return effect;
  }).value;
  if (same(kept.deps, deps)) return;
  undo(kept);
  kept.deps = deps;
  kept.run = run;
  kept.undo = run();
}

function useMemo<T>(make: () => T, deps: readonly unknown[]): T {
  const kept = slot<{ made?: T; deps?: readonly unknown[] }>(() => ({})).value;
  if (!same(kept.deps, deps)) Object.assign(kept, { made: make(), deps });
  return kept.made!;
}

/** What `react` is mocked with. Effects run as they are reached, which is soon enough for a tab. */
export const hooks = {
  useState<T>(first: T | (() => T)) {
    const own = mounted;
    const kept = slot<T>(() => (typeof first === 'function' ? (first as () => T)() : first));
    const set = (next: T | ((was: T) => T)) => {
      const value = typeof next === 'function' ? (next as (was: T) => T)(kept.value) : next;
      if (Object.is(value, kept.value)) return;
      kept.value = value;
      own.dirty = true;
    };
    return [kept.value, set] as const;
  },
  useRef: <T>(first: T) => slot(() => ({ current: first })).value,
  useEffect,
  useMemo,
  useCallback: <T>(callback: T, deps: readonly unknown[]) => useMemo(() => callback, deps),
  useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, get: () => T): T {
    const own = mounted;
    useEffect(() => subscribe(() => void (own.dirty = true)), [subscribe]);
    return get();
  },
};

type Element = ReactElement<Record<string, unknown>>;

function* elements(node: ReactNode): Generator<Element> {
  if (Array.isArray(node)) for (const each of node) yield* elements(each as ReactNode);
  else if (node !== null && typeof node === 'object' && 'props' in node) {
    yield node as Element;
    yield* elements((node as Element).props.children as ReactNode);
  }
}

export interface MountedTab {
  /** The props of the first element drawn now that `is` picks. */
  find(is: (props: Record<string, unknown>) => boolean): Record<string, unknown> | undefined;
  /** Waits for what the tab reads, so it is drawn with it. */
  settled(): Promise<void>;
  /** What another window in its place does to it. */
  unmount(): void;
}

/** Mounts `tab`, its effects run twice as they are in development. */
export function mountTab(tab: () => ReactNode): MountedTab {
  const own: Mounted = { slots: [], effects: [], dirty: true };
  let drawn: ReactNode;
  const draw = () => {
    for (let times = 0; own.dirty; times++) {
      if (times > 50) throw new Error('the tab never stops drawing');
      own.dirty = false;
      mounted = own;
      at = 0;
      drawn = tab();
    }
  };
  draw();
  own.effects.forEach(undo);
  for (const effect of own.effects) effect.undo = effect.run();
  return {
    find(is) {
      draw();
      for (const element of elements(drawn)) if (is(element.props)) return element.props;
      return undefined;
    },
    async settled() {
      draw();
      await new Promise((resolve) => setTimeout(resolve, 0));
      draw();
    },
    unmount: () => own.effects.forEach(undo),
  };
}
