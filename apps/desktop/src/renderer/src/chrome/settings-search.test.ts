import { describe, expect, it } from 'vitest';
import { drawnPane, searchSettings, type SettingsHit } from './settings-search';

/** Each hit as `Group › Section: control, control`. */
const shown = (hits: readonly SettingsHit[]) =>
  hits.map((hit) => `${hit.group.name} › ${hit.section.name}: ${hit.controls.map((control) => control.label).join(', ')}`);

describe('searchSettings', () => {
  it('finds a section by its name, with every control in it', () => {
    expect(shown(searchSettings('appearance', { simplified: false }))).toEqual(['General › Appearance: Mode, Theme, Board background, Frost behind a pop-up, Pop-up fills a wide screen']);
  });

  it('finds controls by their labels across groups, in the order the sidebar lists them', () => {
    expect(shown(searchSettings('path', { simplified: false }))).toEqual(['Advanced › Programs: Claude path, Codex path']);
    expect(shown(searchSettings('notif', { simplified: false }))).toEqual([
      'Alerts › Notifications: Needs you shows, OS notifications, Also while agent-board is in front, Banners when an agent is done, Muted agents',
    ]);
  });

  it('finds a control by the other words it goes by, so one that moved or was renamed is still found', () => {
    expect(shown(searchSettings('spacing', { simplified: false }))).toEqual(['Board › Tidying: Arrange spacing']);
    expect(shown(searchSettings('hooks', { simplified: false }))).toEqual(['Accounts › Other terminals: Show sessions from other terminals']);
    expect(shown(searchSettings('restart', { simplified: false }))).toEqual(['Advanced › Background service: Background service']);
    expect(shown(searchSettings('silence', { simplified: false }))).toEqual(['Alerts › Notifications: Muted agents']);
    expect(shown(searchSettings('dark', { simplified: false }))).toEqual(['General › Appearance: Mode']);
    for (const word of ['maximise', 'maximised', 'maximize']) expect(shown(searchSettings(word, { simplified: false }))).toEqual(['Board › Opening tiles: Double-clicking a tile opens']);
  });

  it.each(['chat width', 'width', 'narrow', 'line length'])("finds both of a chat's width sliders by %s", (query) => {
    const found = searchSettings(query, { simplified: false }).flatMap((hit) => hit.controls.map((control) => control.label));
    expect(found).toEqual(expect.arrayContaining(['Width on the board', 'Width in full screen']));
  });

  it.each(['pause new work', 'pause at', '5-hour', 'week limit'])('finds the usage levels that pause new work by %s', (query) => {
    expect(shown(searchSettings(query, { simplified: false }))).toEqual(['Usage › Pacing: Pause at, % of the 5-hour window']);
  });

  it('ignores case, accents and the space around the words', () => {
    expect(shown(searchSettings('  CLAUDE PÁTH ', { simplified: false }))).toEqual(['Advanced › Programs: Claude path']);
  });

  it("leaves out Classic's agent note look under the Simplified design, and with it the section that holds only it", () => {
    expect(shown(searchSettings('notes', { simplified: false }))).toEqual(['Board › Agent notes: How a note an agent writes looks']);
    expect(shown(searchSettings('notes', { simplified: true }))).toEqual([]);
    expect(shown(searchSettings('terminal card', { simplified: true }))).toEqual([]);
  });

  it('finds no agent sidebar choice under either design: every agent window has the shelves', () => {
    for (const simplified of [false, true]) {
      expect(shown(searchSettings('shelves', { simplified }))).toEqual([]);
      expect(shown(searchSettings('inspector', { simplified }))).toEqual([]);
    }
  });

  it('leaves out the controls only the Simplified design draws, under Classic', () => {
    expect(shown(searchSettings('technical', { simplified: false }))).toEqual([]);
    expect(shown(searchSettings('technical', { simplified: true }))).toEqual(['General › Design: Show technical details']);
    // A section found by its name lists only the controls drawn.
    expect(shown(searchSettings('design', { simplified: false }))).toEqual(['General › Design: Use the Simplified design, Characters, Motion, Tile design, To-do lists']);
  });

  it('finds nothing for an empty query, or one that matches nothing', () => {
    expect(searchSettings('', { simplified: false })).toEqual([]);
    expect(searchSettings('   ', { simplified: false })).toEqual([]);
    expect(searchSettings('zzzz', { simplified: false })).toEqual([]);
  });
});

describe('drawnPane', () => {
  it("keeps a section that is drawn, and falls back to its group when it isn't under this design", () => {
    expect(drawnPane({ group: 'board', section: 'notes' }, false)).toEqual({ group: 'board', section: 'notes' });
    expect(drawnPane({ group: 'board', section: 'notes' }, true)).toEqual({ group: 'board' });
    expect(drawnPane({ group: 'board' }, true)).toEqual({ group: 'board' });
  });
});
