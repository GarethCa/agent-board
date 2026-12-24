import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IntakeLimitState } from '@agent-board/daemon/protocol';
import { LimitLines } from './LimitLines';

const config = { atATime: 2, perDay: 20 };
const state = (slots: number, ...waiting: string[]) => ({ slots: Array.from({ length: slots }, () => ({})), waiting: waiting.map((title) => ({ title })) }) as unknown as IntakeLimitState;
const lines = (now?: IntakeLimitState) => renderToStaticMarkup(createElement(LimitLines, { config, state: now }));

describe('what a limit’s card says under its name', () => {
  it('is its caps and what frees a slot while it holds nothing, or isn’t read yet', () => {
    for (const html of [lines(), lines(state(0))]) {
      expect(html).toContain('2 at a time · 20 a day');
      expect(html).toContain('Frees as its agent finishes');
      expect(html).not.toContain('Running now');
    }
  });

  it('is how many are running, how many wait and which is next, while it holds items', () => {
    const html = lines(state(2, 'Fix the login page', 'Add a dark theme'));
    expect(html).toContain('Running now: 2');
    expect(html).toContain('2 waiting, next is Fix the login page');
  });

  it('gives its caps in full after how many are running, in text that wraps', () => {
    const html = lines(state(1));
    expect(html).toContain('2 at a time · 20 a day');
    // A pill's line is cut to one line, whatever it holds.
    expect(html).not.toMatch(/flow-board-pill-line"[^>]*>2 at a time/);
  });
});
