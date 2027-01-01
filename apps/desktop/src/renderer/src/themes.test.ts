import { describe, expect, it } from 'vitest';
import type { Appearance, Mode } from '../../shared/appearance';
import { followTheme } from './themes';

/** A stand-in for `matchMedia('(prefers-color-scheme: dark)')` that the OS (or the Appearance setting) can flip. */
function scheme(dark: boolean) {
  const listeners = new Set<() => void>();
  return {
    query: {
      get matches() {
        return dark;
      },
      addEventListener: (_type: 'change', listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: 'change', listener: () => void) => listeners.delete(listener),
    },
    flip(to: boolean) {
      dark = to;
      for (const listener of listeners) listener();
    },
    listening: () => listeners.size,
  };
}

const at = (mode: Mode, theme = 'agent-board'): Appearance => ({ mode, theme });

/** Lets what main answered be heard. */
const answered = () => new Promise((resolve) => setTimeout(resolve));

/** A stand-in for a setting's preload API (Appearance), which main can change from any window: `now` is what main has as the page loads. */
function setting<Value>(initial: Value, now = initial) {
  const listeners = new Set<(value: Value) => void>();
  return {
    source: {
      initial,
      get: () => Promise.resolve(now),
      onChanged(listener: (value: Value) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    pick: (value: Value) => listeners.forEach((listener) => listener(value)),
    listening: () => listeners.size,
  };
}

describe('followTheme', () => {
  it('under System, shows the theme for the window’s light or dark mode, and again whenever it switches', () => {
    const os = scheme(false);
    const appearance = setting(at('system'));
    const root = { dataset: {} as DOMStringMap };
    const stop = followTheme(root, os.query, appearance.source);
    expect(root.dataset.theme).toBe('light');
    os.flip(true);
    expect(root.dataset.theme).toBe('dark');
    os.flip(false);
    expect(root.dataset.theme).toBe('light');
    stop();
    expect(os.listening()).toBe(0);
    expect(appearance.listening()).toBe(0);
  });

  it('shows a picked theme whatever the mode, and follows a pick made in any window', () => {
    const os = scheme(false);
    const appearance = setting(at('dark'));
    const root = { dataset: {} as DOMStringMap };
    followTheme(root, os.query, appearance.source);
    expect(root.dataset.theme).toBe('dark');
    appearance.pick(at('light'));
    expect(root.dataset.theme).toBe('light');
    appearance.pick(at('system'));
    os.flip(true);
    expect(root.dataset.theme).toBe('dark');
  });

  it("shows a family's theme for the mode by its id, and its light or dark mode for what follows the mode rather than one theme", () => {
    const os = scheme(false);
    const appearance = setting(at('dark', 'catppuccin'));
    const root = { dataset: {} as DOMStringMap };
    followTheme(root, os.query, appearance.source);
    expect(root.dataset).toMatchObject({ theme: 'catppuccin-mocha', scheme: 'dark' });
    appearance.pick(at('system', 'catppuccin'));
    expect(root.dataset).toMatchObject({ theme: 'catppuccin-latte', scheme: 'light' });
    os.flip(true);
    expect(root.dataset).toMatchObject({ theme: 'catppuccin-mocha', scheme: 'dark' });
    appearance.pick(at('system'));
    expect(root.dataset).toMatchObject({ theme: 'dark', scheme: 'dark' });
  });

  it('shows a theme pack by its id', () => {
    const os = scheme(false);
    const appearance = setting(at('system', 'catppuccin'));
    const root = { dataset: {} as DOMStringMap };
    followTheme(root, os.query, appearance.source);
    expect(root.dataset).toMatchObject({ theme: 'catppuccin-latte', scheme: 'light' });
    os.flip(true);
    expect(root.dataset).toMatchObject({ theme: 'catppuccin-mocha', scheme: 'dark' });
    appearance.pick(at('system', 'nord'));
    expect(root.dataset).toMatchObject({ theme: 'nord', scheme: 'dark' });
  });

  it('draws nothing again when main has the theme already shown', async () => {
    const appearance = setting(at('dark'));
    const written: string[] = [];
    const dataset = new Proxy({} as DOMStringMap, {
      set: (target, key: string, value: string) => {
        written.push(key);
        target[key] = value;
        return true;
      },
    });
    followTheme({ dataset }, scheme(false).query, appearance.source);
    await answered();
    appearance.pick(at('dark'));
    expect(written).toEqual(['theme', 'scheme']);
  });

  // Restart daemon reloads every window, each at the address it was first opened with.
  it('in a window loaded again, shows the theme picked since it was opened, light or dark', async () => {
    for (const [opened, picked, shown] of [
      [at('light'), at('dark'), { theme: 'dark', scheme: 'dark' }],
      [at('dark'), at('light', 'catppuccin'), { theme: 'catppuccin-latte', scheme: 'light' }],
    ] as const) {
      const appearance = setting<Appearance>(opened, picked);
      const root = { dataset: {} as DOMStringMap };
      const stop = followTheme(root, scheme(false).query, appearance.source);
      await answered();
      expect(root.dataset).toMatchObject(shown);
      stop();
    }
  });
});
