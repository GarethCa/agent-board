import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { galleryAgent } from '../board/TileGallery';
import { AgentStatus, IssueChip, WindowHead, type WindowHeadProps } from './WindowHead';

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

  it('hears a double-click on itself, and not one in a menu its buttons open, which React sends up to it', () => {
    const heard = vi.fn();
    const header = WindowHead({ identity: { kind: 'session', name: 'Builder', title: 'Builder' }, onDoubleClick: heard }) as ReactElement<{ onDoubleClick(event: unknown): void }>;
    const [fill, picture] = [{}, {}];
    const currentTarget = { contains: (node: unknown) => node === fill };
    header.props.onDoubleClick({ currentTarget, target: picture });
    expect(heard).not.toHaveBeenCalled();
    header.props.onDoubleClick({ currentTarget, target: fill });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('marks the status out, so the header sizes its pill alone, and draws no mark without one', () => {
    expect(draw({ identity: { kind: 'session', name: 'Builder', title: 'Builder', status: span('status') } })).toContain('<span class="session-window-head-status"><span class="status"></span></span>');
    expect(draw({ identity: { kind: 'session', name: 'Builder', title: 'Builder' } })).not.toContain('session-window-head-status');
  });

  it('leaves the mark out when it is given no harness', () => {
    expect(draw({ identity: { kind: 'session', name: 'Builder', title: 'Builder' } })).not.toContain('session-window-mark');
  });

  it("draws a huddle's issue as its chip, after the chat's name and status", () => {
    const html = draw({ identity: { kind: 'session', harness: 'claude', name: 'Make the dock keep up', title: 'Make the dock keep up', status: span('status') }, facts: createElement(IssueChip, { id: 'ACME-12' }) });
    expect(html).toContain('data-testid="ticket-id"');
    expect(at(html, 'class="status"')).toBeLessThan(at(html, 'ACME-12'));
    expect(html).toContain('session-window-mark');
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

  it('says its status in words on hover too, as a narrow header shows its dot or mark alone', () => {
    expect(status({ agent: working })).toMatch(/class="ui-pill"[^>]*title="thinking"/);
    const asleep = galleryAgent('scheduled');
    const scheduled = { ...asleep, schedule: { ...asleep.schedule!, nextRunAt: new Date(2030, 0, 2, 22, 30).toISOString() } };
    const html = status({ agent: scheduled, frost: true });
    const chip = html.slice(html.indexOf('tile-frost-chip')).replace(/^[^>]*>/, '').replace(/<[^>]*>/g, '');
    expect(chip).toMatch(/^Scheduled · wakes .*22:30/);
    expect(html).toMatch(/data-testid="tile-frost-mark"[^>]*title="Scheduled · wakes [^"]*22:30/);
    expect(html.split(`title="${chip}: its clock wakes it by itself"`)).toHaveLength(3);
    const stopped = status({ agent: { ...paused, state: 'stopped-by-restart' }, frost: true });
    expect(stopped).toContain('<b class="tile-frost-chip-word">Stopped</b><span class="tile-frost-chip-when"> · by a restart</span>');
    expect(stopped.match(/title="Stopped by a restart: Wake starts it again"/g)).toHaveLength(2);
    expect(status({ agent: paused, frost: true })).toContain('title="Paused: Wake, or a message, starts it again"');
    design.simplified = true;
    expect(status({ agent: working })).toMatch(/data-testid="status-mark"[^>]*title="Working"/);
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
