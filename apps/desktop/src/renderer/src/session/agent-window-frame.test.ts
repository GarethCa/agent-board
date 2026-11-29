import { createElement, createRef, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
  members: [],
  onStep: () => {},
};

const frameOf = (given: Partial<AgentWindowFrameInput> = {}) =>
  agentWindowFrame({
    agent: galleryAgent('waiting'),
    simplified: false,
    onClose: () => {},
    onMinimise: () => {},
    minimiseTip: 'Minimise to the dock; it keeps running',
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
  it('has the window buttons as icons, then – back to its tile, and no Pop out or Delete of its own', () => {
    const buttons = html(frameOf().buttons);
    expect(buttons).toMatch(/aria-label="Minimise session window".*aria-label="Maximise session window".*aria-label="Close session window"/s);
    expect(buttons).not.toContain('>Minimise<');
    expect(buttons).not.toContain('Pop out');
    expect(buttons).not.toContain('Delete');
  });

  it('has Pin only while the dock keeps what is pinned, and Restore once maximised', () => {
    expect(html(frameOf().buttons)).not.toContain('Pin to the dock');
    expect(html(frameOf({ pin: { pinned: false, onToggle: () => {} } }).buttons)).toContain('aria-label="Pin to the dock"');
    expect(html(frameOf({ maximise: { maximised: true, toggle: () => {} } }).buttons)).toContain('aria-label="Restore session window"');
  });

  it("starts its header with the steps through its zone's sessions: buttons and a count under Classic, the zone's pop-up under Simplified", () => {
    const classic = html(frameOf({ nav }).start);
    expect(classic).toContain('aria-label="Previous session"');
    expect(classic).toContain('data-testid="session-nav-count"');
    const simplified = html(frameOf({ nav, simplified: true }).start);
    expect(simplified).toContain('data-testid="session-window-zone"');
    expect(simplified).not.toContain('Previous session');
    expect(frameOf().start).toBeUndefined();
  });

  it('is on the board, opens on its Review when asked as a session window is, and leaves its menu as the pop-up has it', () => {
    const frame = frameOf();
    expect(frame.onBoard).toBe(true);
    expect(frame.windowAsks).toBe(true);
    expect(frame.drops).toEqual([]);
    expect(frame.menuEnd).toEqual([]);
  });

  it('leads with its merge gate only for an agent with a branch of its own, a technical detail under Simplified', () => {
    expect(frameOf({ agent: { ...galleryAgent('waiting'), ownsWorktree: false } }).lead).toBeFalsy();
    expect(html(frameOf().lead)).not.toContain('data-technical-detail');
    expect(html(frameOf({ simplified: true }).lead)).toContain('data-technical-detail');
  });
});
