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
  members: [],
  onStep: () => {},
};

const frameOf = (given: Partial<AgentWindowFrameInput> = {}) =>
  agentWindowFrame({
    agent: galleryAgent('waiting'),
    simplified: false,
    shows: 'explicit',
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
  it('has the window buttons as icons, then – back to its tile last, and no Pop out or Delete of its own', () => {
    const buttons = html(frameOf().buttons);
    expect(buttons).toMatch(/aria-label="Minimise session window".*aria-label="Maximise session window"/s);
    expect(buttons).not.toContain('Close session window');
    expect(html(frameOf().closer)).toContain('aria-label="Close session window"');
    expect(buttons).not.toContain('>Minimise<');
    expect(buttons).not.toContain('Pop out');
    expect(buttons).not.toContain('Delete');
  });

  it('draws them all as one quiet group, with no box round –', () => {
    const { buttons, closer } = frameOf({ pin: { pinned: false, onToggle: () => {} } });
    const variants = [...html(createElement('div', null, buttons, closer)).matchAll(/data-variant="(\w+)"/g)].map(([, variant]) => variant);
    expect(variants).toEqual(['ghost', 'ghost', 'ghost', 'ghost']);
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
    expect(frame.menuZone).toBeUndefined();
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
    expect(frameOf({ simplified: true, nav: { ...nav, count: 1 } }).menuZone).toMatchObject([{ disabled: true }, { disabled: true }, { disabled: true }]);
  });

  it("lists its zone's agents and shells in its ⋯ under Simplified, as its zone's pop-up does", () => {
    const here = galleryAgent('waiting');
    const onShow = vi.fn();
    const members = [
      { id: here.sessionId, name: 'Builder', agent: here, onShow: () => {} },
      { id: 'other', name: 'Tester', agent: galleryAgent('thinking'), onShow },
      { id: 'shell', name: 'Dev server', onShow: () => {} },
    ];
    const rows = frameOf({ agent: here, simplified: true, nav: { ...nav, count: 3, members } }).menuZone;
    expect(rows).toMatchObject([
      {
        label: 'Go to another in monorepo',
        disabled: false,
        entries: [
          { label: 'Builder', detail: 'Here', disabled: true },
          { label: 'Tester', detail: 'Working', disabled: false },
          { label: 'Dev server', detail: 'Shell', disabled: false },
        ],
      },
      { label: 'Previous' },
      { label: 'Next' },
    ]);
    const [zone] = rows ?? [];
    if (typeof zone !== 'object' || !('entries' in zone)) throw new Error('no zone list');
    const tester = zone.entries[1];
    if (typeof tester !== 'object' || !('onSelect' in tester)) throw new Error('no row for Tester');
    tester.onSelect();
    expect(onShow).toHaveBeenCalledOnce();
    expect(frameOf({ simplified: true, nav: { ...nav, zone: undefined } }).menuZone).toMatchObject([{ label: 'Go to another loose session' }, {}, {}]);
  });

  it('has its merge gate as its work only for an agent with a branch of its own, a technical detail under Simplified', () => {
    expect(frameOf({ agent: { ...galleryAgent('waiting'), ownsWorktree: false } }).work).toBeFalsy();
    expect(html(frameOf().work)).not.toContain('data-technical-detail');
    expect(html(frameOf({ simplified: true }).work)).toContain('data-technical-detail');
  });
});
