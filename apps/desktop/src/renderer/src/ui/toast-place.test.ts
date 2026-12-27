import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

// jsdom lays nothing out: e2e/toast-place.spec.ts measures the toasts. This holds each bar to being named.
const root = join(import.meta.dirname, '..');
const rules = new Map<string, Record<string, string>>();
postcss.parse(readFileSync(join(root, 'ui/ui.css'), 'utf8')).walkRules((rule) => {
  const decls: Record<string, string> = { ...rules.get(rule.selector) };
  rule.walkDecls((decl) => void (decls[decl.prop] = decl.value.replaceAll(/\s+/g, ' ')));
  rules.set(rule.selector, decls);
});
const top = rules.get('.ui-toasts')?.top ?? '';

const components = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx') && !file.includes('.test.') && !file.includes('Gallery'))
  .map((file) => readFileSync(join(root, file), 'utf8'))
  .join('\n');

const WINDOW = ':is(.session-window, .agent-popup)';

describe('where the toasts sit', () => {
  it('is under the top bar at the least', () => {
    expect(top).toContain('max( var(--island-inset) + var(--island-height),');
  });

  it.each([
    ['the toolbar, on a row of its own too', '.create-toolbar', 'create-toolbar'],
    ['a paused board’s bar', '.paused-bar', 'paused-bar'],
    ['the offer to resume after a restart, on the board or in a window', '.restart-banner', 'restart-banner'],
    ['a window’s header', `${WINDOW} .session-window-head`, 'session-window-head'],
    ['a window’s row of tabs', `${WINDOW} .agent-popup-tabs`, 'agent-popup-tabs'],
    ['a window’s side tabs', `${WINDOW} .agent-shelves-tabs`, 'agent-shelves-tabs'],
    ['a shell window’s strip of tabs', `${WINDOW} .session-window-strip`, 'session-window-strip'],
    ['a split window’s top strips', `${WINDOW} .window-pane[data-top] > .session-tabs`, 'data-top'],
    ['a split shell’s top pane headers', `${WINDOW} .shell-pane[data-top] > .shell-pane-head:not([data-lower] *)`, 'shell-pane-head'],
    ['the rows heading what a window shows', `:is(.session-window, .agent-popup) :is(.doc-head, .plan-head, .web-head, .simulator-tab-head, .pr-head, .whiteboard-sections):not([data-lower] *)`, 'whiteboard-sections'],
  ])('is under %s', (_, selector, component) => {
    const name = rules.get(selector)?.['anchor-name'];
    expect(name).toMatch(/^--toast-/);
    expect(top).toContain(`anchor(${name} bottom, 0px)`);
    // A class renamed in its component would leave the toasts over it.
    expect(components).toContain(component);
  });

  it('takes no head in a window’s lower pane', () => {
    expect(components).toContain('data-lower={pane.rect.y !== 0 || undefined}');
  });

  it('starts past the Mac window buttons over a full-screen view', () => {
    expect(rules.get('body:has(.full-screen) .ui-toasts')?.left).toContain('var(--island-start)');
  });

  it('stops short of a full-screen view’s head buttons in a narrow window', () => {
    expect(rules.get('body:has(.full-screen) .ui-toast')?.['max-width']).toContain('100vw');
  });

  // Nothing can anchor to a full-screen view, and Settings' search box is under its bar.
  it.each([
    ['over a full-screen view’s head', 'body:has(.full-screen) .ui-toasts', 'top', 'full-screen'],
    ['to the right of Settings’ search box and heading', 'body:has(.settings-window) .ui-toasts', 'right', 'settings-window'],
  ])('moves %s', (_, selector, property, component) => {
    expect(rules.get(selector)?.[property]).toBeDefined();
    expect(components).toContain(component);
  });
});
