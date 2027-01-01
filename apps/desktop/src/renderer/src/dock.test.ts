import { describe, expect, it } from 'vitest';
import type { DockMode } from '../../shared/dock';
import { DEFAULT_DOCK, DOCK_MODES } from '../../shared/dock';
import { followDock } from './dock';

const OTHER = DOCK_MODES.find((mode) => mode !== DEFAULT_DOCK)!;

/** The Dock setting's preload API, in a window opened with `initial` while main has `now`. */
const source = (initial: DockMode, now: DockMode) => ({ initial, get: () => Promise.resolve(now), onChanged: () => () => {} });
const answered = () => new Promise((resolve) => setTimeout(resolve));

describe('followDock', () => {
  // Restart daemon reloads every window, each at the address it was first opened with.
  it('opens with the setting it was opened with, then shows the one picked since', async () => {
    const root = { dataset: {} as DOMStringMap };
    followDock(root, source(DEFAULT_DOCK, OTHER));
    expect(root.dataset.dock).toBeUndefined();
    await answered();
    expect(root.dataset.dock).toBe(OTHER);

    followDock(root, source(OTHER, DEFAULT_DOCK));
    expect(root.dataset.dock).toBe(OTHER);
    await answered();
    expect(root.dataset.dock).toBeUndefined();
  });
});
