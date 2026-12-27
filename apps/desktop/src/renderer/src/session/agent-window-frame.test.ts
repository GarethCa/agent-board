import { createElement, createRef, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../ui';
import { galleryAgent } from '../board/TileGallery';
import { agentWindowFrame, type AgentWindowFrameInput } from './agent-window-frame';
import type { WindowNav } from './window-chrome';

const nav: WindowNav = {
  index: 0,
  count: 2,
  zone: { name: 'monorepo', color: '#336699' },
  previous: { name: 'Other' },
  next: { name: 'Other' },
  onStep: () => {},
};

const frameOf = (given: Partial<AgentWindowFrameInput> = {}) =>
  agentWindowFrame({
    agent: galleryAgent('waiting'),
    onClose: () => {},
    onMinimise: () => {},
    minimiseTip: 'To the dock; it keeps running',
    maximise: { maximised: false, toggle: () => {} },
    root: createRef<HTMLElement>(),
    notice: undefined,
    onAttachState: () => {},
    headTabIndex: undefined,
    onHeadDoubleClick: () => {},
    ...given,
  });

const html = (node: ReactNode) => renderToStaticMarkup(createElement(ToastProvider, null, node));

describe("an agent's session window, as its view's frame", () => {
  it('has the window buttons as icons, then × back to its tile last, and no Minimise, Pop out or Delete of its own', () => {
    const buttons = html(frameOf().buttons);
    expect(buttons).toContain('aria-label="Maximise session window"');
    expect(buttons).not.toContain('Back to its tile');
    expect(html(frameOf().closer)).toContain('aria-label="Back to its tile"');
    expect(buttons).not.toContain('Minimise');
    expect(buttons).not.toContain('Pop out');
    expect(buttons).not.toContain('Delete');
  });

  it('draws them all as one quiet group, with no box round ×', () => {
    const { buttons, closer } = frameOf({ pin: { pinned: false, onToggle: () => {} } });
    const variants = [...html(createElement('div', null, buttons, closer)).matchAll(/data-variant="(\w+)"/g)].map(([, variant]) => variant);
    expect(variants).toEqual(['ghost', 'ghost', 'ghost']);
  });

  it('has Pin only while the dock keeps what is pinned, and Restore once maximised', () => {
    expect(html(frameOf().buttons)).not.toContain('Pin to the dock');
    expect(html(frameOf({ pin: { pinned: false, onToggle: () => {} } }).buttons)).toContain('aria-label="Pin to the dock"');
    expect(html(frameOf({ maximise: { maximised: true, toggle: () => {} } }).buttons)).toContain('aria-label="Restore session window"');
  });

  it("starts its header with the steps through its zone's sessions: buttons and a count", () => {
    const classic = html(frameOf({ nav }).start);
    expect(classic).toContain('aria-label="Previous session"');
    expect(classic).toContain('data-testid="session-nav-count"');
    expect(frameOf().start).toBeUndefined();
  });

  it('is on the board, opens on its Review when asked as a session window is, and adds only Minimise to the menu the pop-up has', () => {
    const frame = frameOf();
    expect(frame.onBoard).toBe(true);
    expect(frame.windowAsks).toBe(true);
    expect(frame.drops).toEqual([]);
    expect(frame.menuEnd).toMatchObject([{ label: 'Minimise', hint: 'To the dock; it keeps running' }]);
    expect(frame.menuZone).toBeUndefined();
  });

  it('minimises from its ⋯', () => {
    const onMinimise = vi.fn();
    const [row] = frameOf({ onMinimise }).menuEnd;
    if (typeof row !== 'object' || !('onSelect' in row)) throw new Error('no Minimise');
    row.onSelect();
    expect(onMinimise).toHaveBeenCalledOnce();
  });

  it("steps through its zone from its ⋯ too, with each step's key, as a narrow header has no room for the buttons", () => {
    const onStep = vi.fn();
    const rows = frameOf({ nav: { ...nav, onStep } }).menuZone;
    expect(rows).toMatchObject([
      { label: 'Previous', shortcut: '⌘[', disabled: false },
      { label: 'Next', shortcut: '⌘]', disabled: false },
    ]);
    for (const row of rows ?? []) if (typeof row === 'object' && 'onSelect' in row) row.onSelect();
    expect(onStep.mock.calls).toEqual([[-1], [1]]);
    expect(frameOf({ nav: { ...nav, count: 1 } }).menuZone).toMatchObject([{ disabled: true }, { disabled: true }]);
  });

  it('has its merge gate as its work only for an agent with a branch of its own', () => {
    expect(frameOf({ agent: { ...galleryAgent('waiting'), ownsWorktree: false } }).work).toBeFalsy();
    expect(html(frameOf().work)).not.toBe('');
  });
});
