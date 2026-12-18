import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const looks = readFileSync(new URL('./chat-looks.css', import.meta.url), 'utf8');
const cards = readFileSync(new URL('./chat-cards.css', import.meta.url), 'utf8');

/** What every rule whose selector list ends in exactly this selector declares. */
const rule = (css: string, selector: string) =>
  css
    .split(`\n${selector} {\n`)
    .slice(1)
    .map((body) => body.split('\n}')[0])
    .join('\n');

describe("an action's line in the chat", () => {
  it("is quieter than the prose: its word and what it acted on are the window's soft ink, in every look", () => {
    expect(rule(looks, '.chat-call-line b')).toContain('color: var(--window-ink-soft)');
    expect(rule(looks, '.chat-call-target')).toContain('color: var(--window-ink-soft)');
    // What it came to, and a folded run or thinking, take the line's own soft ink.
    expect(rule(looks, '.chat-call-line')).toContain('color: var(--window-ink-soft)');
    expect(rule(looks, '.chat-fold')).toContain('color: var(--window-ink-soft)');
    // Cards draws a call as a card, its word in the same soft ink.
    expect(rule(cards, '.chat-card-head b')).toContain('color: var(--window-ink-soft)');
    expect(rule(cards, '.chat-card-head')).toContain('color: var(--window-ink-soft)');
  });

  it('keeps a failure red, a prompt waiting on you marked, and what the agent is doing now at full strength', () => {
    expect(rule(looks, ".chat-call-line .chat-tool-outcome[data-tone='bad']")).toContain('color: var(--window-danger)');
    expect(rule(looks, '.chat-fold-failed')).toContain('color: var(--window-danger)');
    expect(rule(cards, ".chat-card[data-live='failed'] > .chat-card-head b")).toContain('color: var(--window-danger)');
    expect(rule(cards, "[data-tone='wait'] > .chat-card-head b")).toContain('color: var(--window-warning)');
    expect(rule(looks, '.chat-doing b')).toContain('color: var(--window-ink)');
  });

  it('reads at full strength once pointed at or opened', () => {
    expect(rule(looks, ".chat-call-line:is(:hover, :focus-visible, :focus-within, [aria-expanded='true']) :is(b, .chat-call-target)")).toContain('color: var(--window-ink)');
  });
});

describe("the chat's message box", () => {
  it('spans the whole pane in every look, inset as every look keeps it, not the width of the words', () => {
    const roomy = ".composer[data-chat-look]:where(:not([data-chat-look='cards']))";
    expect(looks).toContain(`${roomy},\n:is(.pane-decision, .pane-decision-later):has(~ ${roomy}) {\n  --chat-side: var(--space-3-5);\n}`);
    // Nothing sizes it to the words: no look's measure reaches it.
    expect(looks).not.toMatch(/data-chat-look[^{]*\{\n {2}--chat-measure/);
  });
});

describe('Thread and Hover', () => {
  const hover = ".chat-view[data-style='hover'] .chat-ruled";

  it('hang each run of actions off a thin rule with no fill, its lines small and muted', () => {
    const run = rule(looks, '.chat-ruled');
    expect(run).toContain('border-left: 2px solid var(--chat-rule)');
    expect(run).not.toContain('background');
    expect(run).toContain('--chat-rule: var(--window-edge)');
    const line = rule(looks, '.chat-ruled .chat-fold');
    expect(line).toContain('color: var(--window-ink-soft)');
    expect(line).toContain('font-size: var(--chat-small)');
  });

  it('redden the stretch of the rule beside a failed action', () => {
    expect(rule(looks, ".chat-ruled > .chat-call[data-status='failed']::before")).toContain('background: var(--window-danger)');
  });

  it("keep a line's whole command or path out of sight, but in Hover's run while it is pointed at or reached from the keyboard", () => {
    expect(rule(looks, '.chat-call-whole')).toContain('display: none');
    expect(rule(looks, `${hover}:is(:hover, :has(:focus-visible)) .chat-call-whole`)).toContain('display: block');
    expect(rule(looks, `${hover}:is(:hover, :has(:focus-visible)) .chat-call-whole`)).toContain('white-space: pre-wrap');
    expect(rule(looks, `${hover}:is(:hover, :has(:focus-visible)) .chat-call-target:has(+ .chat-call-whole)`)).toContain('display: none');
  });

  it("show Hover's results and times only on a run pointed at or reached from the keyboard, or for an action that failed or runs", () => {
    expect(rule(looks, `${hover} .chat-call-line :is(.chat-tool-outcome, .chat-call-time)`)).toContain('opacity: 0');
    expect(looks).toContain(
      `${hover}:is(:hover, :has(:focus-visible)) .chat-call-line :is(.chat-tool-outcome, .chat-call-time),\n${hover} .chat-call:is([data-status='failed'], [data-status='running']) .chat-call-line :is(.chat-tool-outcome, .chat-call-time) {\n  opacity: 1;\n}`,
    );
  });

  it('let a line clicked open leave Hover\'s run unlit once the pointer goes', () => {
    expect(looks).not.toMatch(/\[data-style='hover'\][^{]*:focus-within/);
  });

  it('light a run in Hover when pointed at, its rule the accent, and in the focus colour when reached from the keyboard', () => {
    expect(rule(looks, `${hover}:is(:hover, :has(:focus-visible))`)).toContain('background:');
    expect(rule(looks, `${hover}:hover`)).toContain('border-left-color: var(--window-accent)');
    expect(rule(looks, `${hover}:has(:focus-visible)`)).toContain('border-left-color: var(--window-focus)');
  });
});
