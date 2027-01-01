import { describe, expect, it } from 'vitest';
import { pageTerminals } from './keep-off-screen';
import type { KeptEntry, LetGoReason } from './kept-terminals';

/** The store a page keeps its terminals in, and each one let go, with why. */
function page() {
  const kept = pageTerminals();
  const gone: [string, LetGoReason][] = [];
  const show = (id: string) => kept.add(id, { bytes: () => 1, dispose: (reason) => void gone.push([id, reason]) } satisfies KeptEntry);
  return { kept, gone, show };
}

const numbered = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name}${index + 1}`);

/** Once the page has finished the change it is in, as its terminals over the limit go. */
const settled = () => Promise.resolve();

describe("a page's terminals off screen", () => {
  it('are 8 at most, the last seen, however little they hold', async () => {
    const { kept, gone, show } = page();
    const ids = numbered('s', 9);
    ids.forEach(show);
    ids.forEach(kept.park);
    await settled();
    expect(gone).toEqual([['s1', 'budget']]);
    expect(kept.parked().count).toBe(8);
  });

  it('all come back when two zones of six swap in one change', async () => {
    const { kept, gone, show } = page();
    const [first, second] = [numbered('a', 6), numbered('b', 6)];
    second.forEach(show);
    second.forEach(kept.park);
    await settled();
    first.forEach(show);
    // The panes that go leave before the ones that come are shown.
    first.forEach(kept.park);
    expect(second.filter((id) => kept.take(id) === undefined)).toEqual([]);
    await settled();
    expect(gone).toEqual([]);
    expect(kept.parked().count).toBe(6);
  });
});
