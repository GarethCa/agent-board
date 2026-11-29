import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { galleryAgent } from '../board/TileGallery';
import { AgentStatus, WindowHead, type WindowHeadProps } from './WindowHead';

/** A server render has no window, so it draws Classic: this stands in for the Simplified design's switch. */
const design = vi.hoisted(() => ({ simplified: false }));
vi.mock('../design', async (actual) => ({ ...(await actual<typeof import('../design')>()), useSimplified: () => design.simplified }));

const span = (className: string) => createElement('span', { className });
const draw = (props: Omit<WindowHeadProps, 'children'>, children?: string) => renderToStaticMarkup(createElement(WindowHead, props, children === undefined ? undefined : span(children)));
/** Where each piece starts in the markup, to check their order. */
const at = (html: string, part: string) => {
  const found = html.indexOf(part);
  expect(found, part).toBeGreaterThanOrEqual(0);
  return found;
};

describe('a window header', () => {
  it("draws a session's mark, name and status, then its facts, the fill and its buttons, in that order", () => {
    const html = draw({ lead: span('nav'), identity: { kind: 'session', harness: 'codex', name: 'Builder', title: 'Builder, the long title', status: span('status') }, facts: span('facts') }, 'buttons');
    const order = ['nav', 'session-window-mark', 'session-window-name', 'status', 'facts', 'session-window-head-fill', 'buttons'].map((part) => at(html, `class="${part}`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('title="Builder, the long title"');
    expect(html).toContain('>Builder</h2>');
  });

  it('marks the status out, so the header sizes its pill alone, and draws no mark without one', () => {
    expect(draw({ identity: { kind: 'session', name: 'Builder', title: 'Builder', status: span('status') } })).toContain('<span class="session-window-head-status"><span class="status"></span></span>');
    expect(draw({ identity: { kind: 'session', name: 'Builder', title: 'Builder' } })).not.toContain('session-window-head-status');
  });

  it('leaves the mark out when it is given no harness', () => {
    expect(draw({ identity: { kind: 'session', name: 'Builder', title: 'Builder' } })).not.toContain('session-window-mark');
  });

  it("draws a ticket's id and its title, in the title's class", () => {
    const html = draw({ identity: { kind: 'ticket', id: 'ACME-12', title: 'Make the dock keep up', titleClassName: 'agent-popup-title' } });
    expect(html).toContain('data-testid="ticket-id"');
    expect(at(html, 'ACME-12')).toBeLessThan(at(html, 'class="agent-popup-title" title="Make the dock keep up">Make the dock keep up<'));
    expect(html).not.toContain('session-window-mark');
  });

  it('leaves the id out of a ticket that has none', () => {
    expect(draw({ identity: { kind: 'ticket', id: undefined, title: 'A plain ticket', titleClassName: 'agent-popup-title' } })).not.toContain('ticket-id');
  });

  it('adds its place’s classes, and drags the window only in a window of its own', () => {
    const own = draw({ className: 'agent-popup-head', dragsWindow: true, tabIndex: -1, identity: { kind: 'session', name: 'n', title: 'n' } });
    expect(own).toMatch(/^<header class="session-window-head agent-popup-head" data-drag-region="true" tabindex="-1">/);
    const board = draw({ identity: { kind: 'session', name: 'n', title: 'n' } });
    expect(board).toMatch(/^<header class="session-window-head">/);
  });
});

describe("an agent's status in its header", () => {
  afterEach(() => {
    design.simplified = false;
  });
  const status = (props: Parameters<typeof AgentStatus>[0]) => renderToStaticMarkup(createElement(AgentStatus, props));
  const working = galleryAgent('thinking');
  const paused = galleryAgent('hibernated');

  it('is a pill under Classic, and a mark under Simplified', () => {
    expect(status({ agent: working })).toContain('ui-pill');
    design.simplified = true;
    expect(status({ agent: working })).toContain('data-testid="status-mark"');
    expect(status({ agent: working })).not.toContain('ui-pill');
  });

  it('stays a pill under Simplified when asked for one', () => {
    design.simplified = true;
    const html = status({ agent: working, look: 'pill' });
    expect(html).toContain('ui-pill');
    expect(html).not.toContain('status-mark');
  });

  it('puts a paused agent’s frost mark first and its frozen chip in place of its status, only with frost', () => {
    const frosted = status({ agent: paused, frost: true });
    expect(frosted).toMatch(/^<span class="tile-frost-mark"/);
    expect(frosted).toContain('data-testid="frozen-chip"');
    expect(frosted).not.toContain('ui-pill');
    const plain = status({ agent: paused });
    expect(plain).not.toContain('tile-frost-mark');
    expect(plain).not.toContain('frozen-chip');
  });

  it('draws a working agent’s status as it is, frost or not', () => {
    const html = status({ agent: working, frost: true });
    expect(html).not.toContain('tile-frost-mark');
    expect(html).not.toContain('frozen-chip');
    expect(html).toContain('ui-pill');
  });
});
