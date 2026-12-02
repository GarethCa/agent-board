import { describe, expect, it } from 'vitest';
import { BUILT_IN_PREFABS } from '@agent-board/daemon/crew-prefabs';
import type { LibraryPrefab } from '@agent-board/daemon/protocol';
import { sheetStart, huddlePresets } from './huddle-sheet';

const library = BUILT_IN_PREFABS.map((prefab): LibraryPrefab => ({ ...prefab, builtIn: true, editedAt: null }));

describe("the New huddle sheet's helpers", () => {
  it('offers the prefabs that start inside a huddle, the chat left out of each', () => {
    const presets = huddlePresets(library, () => 'lead');
    expect(presets.map((each) => each.name)).toEqual(['Design, build, review', 'Huddle', 'Just the chat']);
    expect(presets[0]).toMatchObject({ label: 'Design → Build → Review', detail: 'Opus high, Opus medium, Opus medium', kinds: ['design', 'build', 'review'] });
    expect(presets[1]).toMatchObject({ label: 'Build → Review', kinds: ['build', 'review'] });
    // A lead leaves the code to a builder, so even a chat alone starts one.
    expect(presets[2]).toMatchObject({ label: 'Build', kinds: ['build'] });
    expect(huddlePresets(library, () => 'implementer')[2]).toMatchObject({ label: 'Just the chat', detail: 'It starts helpers when it needs them', kinds: [] });
  });

  it('drops the builder when the chat builds, and says so', () => {
    const presets = huddlePresets(library, () => 'implementer');
    expect(presets[0]).toMatchObject({ label: 'Design → Review', kinds: ['design', 'review'], chatBuilds: true });
    expect(presets[1]).toMatchObject({ label: 'Review', kinds: ['review'] });
  });

  it("words a prefab picked as the other kind of chat by that kind, not by the prefab's own purpose", () => {
    // The Huddle prefab's chat builds; led instead, its purpose would say so of a row with a builder.
    expect(huddlePresets(library, () => 'lead')[1]!.detail).toBe('The chat leads; a builder writes the code');
    expect(huddlePresets(library, () => 'implementer')[0]!.detail).toBe('Opus high, Opus medium');
  });

  it("says each prefab's own kind of chat", () => {
    expect(huddlePresets(library, (prefab) => prefab.huddleChat!).map((each) => each.huddleChat)).toEqual(['lead', 'implementer', 'implementer']);
  });
});

describe('the New huddle sheet, as it opens', () => {
  const own = huddlePresets(library, (prefab) => prefab.huddleChat!);

  it('starts on the implementer, with the first prefab whose chat is one', () => {
    expect(sheetStart(own)).toEqual({ name: 'Huddle', kind: 'implementer' });
  });

  it('starts on the prefab asked for, as the kind of chat it says', () => {
    expect(sheetStart(own, 'design, build, review')).toEqual({ name: 'Design, build, review', kind: 'lead' });
    expect(sheetStart(own, 'nothing like it')).toEqual({ name: 'Huddle', kind: 'implementer' });
  });

  it('starts on the implementer with the first prefab when every one leads', () => {
    expect(sheetStart(own.filter((each) => each.huddleChat === 'lead'))).toEqual({ name: 'Design, build, review', kind: 'implementer' });
    expect(sheetStart([])).toEqual({ name: undefined, kind: 'implementer' });
  });
});
