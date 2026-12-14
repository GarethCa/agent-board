/** Calls held for a moment before they run, each by a key, so Undo can stop one first. */
export interface HeldCalls {
  /**
   * Runs `call` for `key` `afterMs` from now (the default the calls were made with, unless a test shortens it), unless
   * it is undone first. One already waiting for the key stands: a second click doesn't run twice, or put the first off.
   */
  later(key: string, call: () => void, afterMs?: number): void;
  /** Cancels the key's waiting call, so it never runs; false when there was none. */
  undo(key: string): boolean;
  /** When the key's waiting call runs, or undefined for none. */
  pendingAt(key: string): number | undefined;
  /** The keys with a call waiting, the same set until one starts, is undone or runs. */
  waiting(): ReadonlySet<string>;
  /** Calls `listener` whenever a call starts waiting, is undone or runs. Returns the unsubscribe function. */
  onChange(listener: () => void): () => void;
  /** Calls `listener` with the key whenever its waiting call is undone. Returns the unsubscribe function. */
  onUndo(listener: (key: string) => void): () => void;
}

/**
 * Calls held `defaultMs` before they run, kept outside React, so closing the list that started one keeps it. The
 * pattern behind accepting changes and dismissing a request, each with Undo.
 */
export function heldCalls(defaultMs: number): HeldCalls {
  const pending = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Set<() => void>();
  const undoListeners = new Set<(key: string) => void>();
  let keys: ReadonlySet<string> = new Set();
  const changed = () => {
    keys = new Set(pending.keys());
    listeners.forEach((listener) => listener());
  };
  return {
    later(key, call, afterMs = defaultMs) {
      if (pending.has(key)) return;
      const timer = setTimeout(() => {
        pending.delete(key);
        changed();
        call();
      }, afterMs);
      pending.set(key, { at: Date.now() + afterMs, timer });
      changed();
    },
    undo(key) {
      const waiting = pending.get(key);
      if (waiting === undefined) return false;
      clearTimeout(waiting.timer);
      pending.delete(key);
      changed();
      undoListeners.forEach((listener) => listener(key));
      return true;
    },
    pendingAt: (key) => pending.get(key)?.at,
    waiting: () => keys,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onUndo(listener) {
      undoListeners.add(listener);
      return () => undoListeners.delete(listener);
    },
  };
}
