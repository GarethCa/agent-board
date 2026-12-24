import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusShownTerminal, PopupViewSwitch } from './agent-view/AgentViewHeader';

// The switch as last drawn, to click it: static markup runs no handlers.
const drawn = vi.hoisted(() => ({ click: (() => {}) as (id: string) => void }));
vi.mock('../ui', async (original) => {
  const ui = await original<typeof import('../ui')>();
  return {
    ...ui,
    Segmented: (props: Parameters<typeof ui.Segmented<string>>[0]) => {
      drawn.click = (id) => props.onChange(id);
      return createElement(ui.Segmented<string>, props);
    },
  };
});

const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8');
const draw = (agentOn: boolean) => renderToStaticMarkup(createElement(PopupViewSwitch, { viewKey: 'a1', agentOn, leave() {} }));

describe("the pop-up header's Chat | Terminal switch", () => {
  it('names every agent in the pop-up, and dims, saying so, while a view or shell tab is on', () => {
    const on = draw(true);
    expect(on).toContain('aria-label="View of every agent in this pop-up"');
    expect(on).not.toContain('data-dimmed');
    expect(on).toContain('title="Every agent in this pop-up"');
    const off = draw(false);
    expect(off).toContain('data-dimmed="true"');
    expect(off).toContain('title="Applies when an agent tab is on"');
    expect(css).toMatch(/\.agent-popup-switch\[data-dimmed\]\s*\{[^}]*opacity/);
  });

  it('presses no button, dimmed, while a split body shows nothing it can name', () => {
    const html = renderToStaticMarkup(createElement(PopupViewSwitch, { viewKey: 'a1', agentOn: false, nonePressed: true, review: { on: undefined, show() {} }, leave() {} }));
    expect(html).not.toContain('aria-pressed="true"');
    expect(html).toContain('data-dimmed="true"');
  });

  it('has Review and PR while the agent shown has a review page, whichever is on picked and nothing dimmed', () => {
    const review = (on: 'review' | 'pr' | undefined) => renderToStaticMarkup(createElement(PopupViewSwitch, { viewKey: 'a1', agentOn: on === undefined, review: { on, show() {} }, leave() {} }));
    const picked = (html: string) => /aria-pressed="true"[^>]*>.*?ui-segmented-label">([^<]+)</.exec(html)?.[1];
    expect([...review('review').matchAll(/class="ui-segmented-label">([^<]+)</g)].map((each) => each[1])).toEqual(['Chat', 'Terminal', 'Review', 'PR']);
    expect(picked(review('review'))).toBe('Review');
    expect(picked(review('pr'))).toBe('PR');
    expect(picked(review(undefined))).toBe('Terminal');
    expect(review('review')).not.toContain('data-dimmed');
    expect(draw(true)).not.toContain('>Review<');
  });

  it('keeps its words in each button, which fold to its icons in a narrow header', () => {
    const html = draw(true);
    expect(html.match(/class="ui-segmented-label"/g)).toHaveLength(2);
    expect(html).toContain('>Chat<');
    expect(html).toContain('>Terminal<');
    expect(css).toMatch(/\.agent-popup-head\s*\{[^}]*container-type:\s*inline-size/);
    expect(css).toMatch(/@container \(max-width: 750px\)\s*\{\s*:is\(\.agent-popup-switch \.ui-segmented-label, \.agent-popup-work-word\)\s*\{[^}]*clip-path/);
  });

  it('folds when a frozen agent wakes before the name loses its room, sooner beside a merge gate', () => {
    expect(css).toMatch(/@container \(max-width: 1200px\)\s*\{\s*\.agent-popup-head \.tile-frost-chip-when\s*\{[^}]*clip-path/);
    expect(css).toMatch(/@container \(max-width: 1440px\)\s*\{\s*\.agent-popup-head:has\(\.gate-controls button[^{]*\.tile-frost-chip-when\s*\{[^}]*clip-path/);
  });

  it('with a review, keeps only the picked tab’s word from 1120 px, and none from 860 px', () => {
    const rule = (width: number, selector: string) => new RegExp(`@container \\(max-width: ${width}px\\)\\s*\\{\\s*${selector.replace(/[[\]().]/g, '\\$&')}\\s*\\{[^}]*clip-path`);
    expect(css).toMatch(rule(1120, ".agent-popup-switch[data-review] button[aria-pressed='false'] .ui-segmented-label"));
    expect(css).toMatch(rule(860, '.agent-popup-switch[data-review] .ui-segmented-label'));
    expect(css).not.toMatch(rule(1120, '.agent-popup-switch[data-review] .ui-segmented-label'));
    // The chat's controls fold the switch's words sooner only where it has no review.
    expect(css).toContain('.agent-popup-head:has(.chat-controls) .agent-popup-switch:not([data-review]) .ui-segmented-label');
  });
});

describe("a click on the switch's Chat or Terminal", () => {
  afterEach(() => vi.unstubAllGlobals());
  const click = (id: 'chat' | 'terminal', props: Partial<Parameters<typeof PopupViewSwitch>[0]>) => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    const leave = vi.fn();
    renderToStaticMarkup(createElement(PopupViewSwitch, { viewKey: 'a1', agentOn: false, leave, ...props }));
    drawn.click(id);
    return leave.mock.calls.length;
  };
  const review = (on: 'review' | 'pr' | undefined) => ({ on, show() {} });

  it("brings the agent's own tab forward while no button is pressed, with or without a review page", () => {
    for (const id of ['chat', 'terminal'] as const) {
      expect(click(id, { nonePressed: true })).toBe(1);
      expect(click(id, { nonePressed: true, review: review(undefined) })).toBe(1);
    }
  });

  it('brings it forward from the review page or pull request', () => {
    expect(click('chat', { review: review('review') })).toBe(1);
    expect(click('terminal', { review: review('pr') })).toBe(1);
  });

  it('leaves the tabs alone otherwise, as on a shell tab in one pane', () => {
    expect(click('chat', {})).toBe(0);
    expect(click('terminal', { agentOn: true, review: review(undefined) })).toBe(0);
  });
});

describe('the keyboard after Terminal is picked', () => {
  // A terminal in the view, in the agent's own tab or a shell's, on screen or not: what the lookup asks of it.
  const terminal = (of: 'agent' | 'shell', hidden = false) => {
    const matches: Record<string, boolean> = { '[hidden]': hidden, '.session-terminal-view': of === 'agent' };
    return { closest: (selector: string) => (matches[selector] ? {} : null), focus: vi.fn() };
  };
  const focused = (...terminals: ReturnType<typeof terminal>[]) => {
    const head = { parentElement: { querySelectorAll: () => terminals } };
    focusShownTerminal({ closest: () => head } as unknown as Element);
    return terminals.map((each) => each.focus.mock.calls.length);
  };

  it("goes to the agent's terminal, not the shell's in the pane left of it", () => {
    expect(focused(terminal('shell'), terminal('agent'))).toEqual([0, 1]);
  });

  it("goes to the shell's while the agent's is not on screen", () => {
    expect(focused(terminal('agent', true), terminal('shell'))).toEqual([0, 1]);
  });
});
