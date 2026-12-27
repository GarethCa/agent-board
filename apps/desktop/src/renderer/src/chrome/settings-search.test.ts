import { describe, expect, it } from 'vitest';
import { searchSettings, type SettingsHit } from './settings-search';

/** Each hit as `Group › Section: control, control`. */
const shown = (hits: readonly SettingsHit[]) =>
  hits.map((hit) => `${hit.group.name} › ${hit.section.name}: ${hit.controls.map((control) => control.label).join(', ')}`);

describe('searchSettings', () => {
  it('finds a section by its name, with every control in it', () => {
    expect(shown(searchSettings('appearance'))).toEqual(['General › Appearance: Mode, Theme, Interface size, Board background, Frost behind a pop-up, Pop-up fills a wide screen']);
  });

  it('finds controls by their labels across groups, in the order the sidebar lists them', () => {
    expect(shown(searchSettings('path'))).toEqual(['Advanced › Programs: Claude path, Codex path']);
    expect(shown(searchSettings('notif'))).toEqual([
      'Alerts › Tell me when: Tell me when',
      'Alerts › Channels: Channels, Also while agent-board is in front',
      'Alerts › Quiet hours: Quiet hours',
      'Alerts › Needs you list: Muted agents',
    ]);
  });

  it('finds a control by the other words it goes by, so one that moved or was renamed is still found', () => {
    expect(shown(searchSettings('spacing'))).toEqual(['Board › Tidying: Tidy spacing']);
    expect(shown(searchSettings('hooks'))).toEqual(['Accounts › Other terminals: Show sessions from other terminals']);
    expect(shown(searchSettings('restart'))).toEqual(['Advanced › Background service: Background service']);
    expect(shown(searchSettings('silence'))).toEqual(['Alerts › Quiet hours: Quiet hours', 'Alerts › Needs you list: Muted agents']);
    expect(shown(searchSettings('dark'))).toEqual(['General › Appearance: Mode']);
    for (const word of ['maximise', 'maximised', 'maximize']) expect(shown(searchSettings(word))).toEqual(['Board › Opening tiles: Double-clicking a tile opens']);
  });

  it.each([
    ['ntfy', 'Alerts › Channels: Channels'],
    ['phone', 'Alerts › Channels: Channels'],
    ['slack', 'Alerts › Channels: Channels'],
    ['discord', 'Alerts › Channels: Channels'],
    ['quiet hours', 'Alerts › Quiet hours: Quiet hours'],
    ['do not disturb', 'Alerts › Quiet hours: Quiet hours'],
    ['os notifications', 'Alerts › Tell me when: Tell me when'],
    ['banners when an agent is done', 'Alerts › Tell me when: Tell me when'],
    ['in front', 'Alerts › Channels: Also while agent-board is in front'],
    ['banners', 'Alerts › Channels: Channels, Also while agent-board is in front'],
  ])('finds the part of Alerts that %s is about', (query, hit) => {
    expect(shown(searchSettings(query))).toContain(hit);
  });

  it.each(['chat width', 'width', 'narrow', 'line length'])("finds both of a chat's width sliders by %s", (query) => {
    const found = searchSettings(query).flatMap((hit) => hit.controls.map((control) => control.label));
    expect(found).toEqual(expect.arrayContaining(['Width on the board', 'Width in full screen']));
  });

  it.each(['pause new work', 'pause at', '5-hour', 'week limit'])('finds the usage levels that pause new work by %s', (query) => {
    expect(shown(searchSettings(query))).toEqual(['Usage › Pacing: Pause at, % of the 5-hour window']);
  });

  it('ignores case, accents and the space around the words', () => {
    expect(shown(searchSettings('  CLAUDE PÁTH '))).toEqual(['Advanced › Programs: Claude path']);
  });

  it('finds how an agent’s note looks', () => {
    expect(shown(searchSettings('notes'))).toEqual(['Board › Agent notes: How a note an agent writes looks']);
  });

  it('lists every control of a section found by its name', () => {
    expect(shown(searchSettings('design'))).toEqual(['General › Design: Characters, Motion, Tile design, To-do lists']);
  });

  it('finds nothing for an empty query, or one that matches nothing', () => {
    expect(searchSettings('')).toEqual([]);
    expect(searchSettings('   ')).toEqual([]);
    expect(searchSettings('zzzz')).toEqual([]);
  });
});
