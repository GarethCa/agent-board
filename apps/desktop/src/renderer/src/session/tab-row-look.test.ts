import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');

/** What a rule with exactly this selector declares. */
const rule = (selector: string) => css.split(`\n${selector} {\n`)[1]?.split('\n}')[0] ?? '';
const token = (name: string) => tokens.match(new RegExp(`${name}: ([^;]+);`))?.[1];

describe("the look of a row's tabs in an open agent's view", () => {
  it('puts the accent line under the open tab, and a quieter one under the tab the user came from', () => {
    expect(rule(".agent-popup-tabs .session-tab:is([data-active], [data-beside])")).toContain('box-shadow: var(--shadow-tab-open)');
    expect(rule(".agent-popup-tabs .session-tab[data-from]:not([data-beside])")).toContain('box-shadow: var(--shadow-tab-from)');
    expect(token('--shadow-tab-open')).toContain('var(--accent)');
    expect(token('--shadow-tab-from')).not.toContain('var(--accent)');
  });

  it('makes every tab as tall as the tallest, so their labels sit on one line whatever leads or ends them', () => {
    expect(rule('.agent-popup-tabs .session-tabs-list')).toContain('align-items: stretch');
    // +n and + are centred in an end as tall as the tabs, as each label is in its tab: padding on one side would lift them off the line.
    expect(rule('.agent-popup-row-end')).toContain('align-items: center');
    expect(rule('.agent-popup-row-end')).toContain('align-self: stretch');
    expect(rule('.agent-popup-row-end')).not.toContain('padding');
  });
});

describe("the strip over a side of an agent's split screen", () => {
  const over = (theme: string) => `.window-pane:is([data-page-theme='light'], [data-page-theme='match'])${theme}`;

  it('is dark over a terminal, and the chat\'s own over a light chat, its open tab on the chat\'s page', () => {
    expect(rule('.window-pane > .session-tabs')).toContain('background: var(--window-chrome)');
    expect(rule(over(' > .session-tabs'))).toContain('background: var(--window-panel)');
    expect(rule(over(' .session-tab[data-active]'))).toContain('background: var(--window-bg)');
  });
});

describe("the words of an open agent's header", () => {
  it('never shrinks its state or its count, so each is whole or folded away', () => {
    expect(rule('.agent-popup-head :is(.session-window-head-status > .ui-pill, .session-nav-count)')).toContain('flex: none');
  });
});
