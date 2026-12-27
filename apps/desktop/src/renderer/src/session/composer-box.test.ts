import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { AttachmentRow } from './AttachmentRow';
import type { Attachment } from './attachments';
import { Composer } from './Composer';

vi.mock('../ui/Tooltip', () => ({ Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement('div', {}, children, createElement('div', { role: 'tooltip' }, content)) }));

const agent = (more: object = {}) => ({ sessionId: 's', name: 'Ada', state: 'waiting', harness: 'claude', endedAt: null, reviewOf: null, ...more }) as unknown as Agent;
const attachment = (more: Partial<Attachment>): Attachment => ({ id: 1, file: new File(['abc'], 'x'), name: 'plan 2026.pdf', folder: false, image: false, status: 'ready', path: '/x', again: false, ...more });

describe('the message box', () => {
  test('has a + and a Send that says why it is greyed, and no hint line', () => {
    const html = renderToStaticMarkup(createElement(Composer, { agent: agent() }));
    expect(html).toMatch(/<button[^>]*aria-label="Add images or files"/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*aria-label="Send"[^>]*aria-disabled="true"/);
    expect(html).toContain('Write a message first');
    expect(html).not.toContain('paste an image');
    expect(html).toMatch(/<input[^>]*type="file"[^>]*multiple/);
  });

  test('has neither when the agent can take no message', () => {
    const html = renderToStaticMarkup(createElement(Composer, { agent: agent({ state: 'needs-permission' }) }));
    expect(html).not.toContain('<button');
    expect(html).not.toContain('type="file"');
  });
});

describe('the attachments', () => {
  const draw = (one: Partial<Attachment>, box = true) => renderToStaticMarkup(createElement(AttachmentRow, { attachments: [attachment(one)], ...(box && { onRemove: () => {}, onRetry: () => {} }) }));

  test('a file is a chip with its name, type and size, to remove', () => {
    const html = draw({});
    expect(html).toContain('title="plan 2026.pdf"');
    expect(html).toContain('PDF, 3 bytes');
    expect(html).toContain('aria-label="Remove plan 2026.pdf"');
  });

  test('an image being copied spins', () => {
    const html = draw({ image: true, status: 'copying' });
    expect(html).toContain('data-kind="image"');
    expect(html).toContain('ui-spinner');
    expect(html).toContain('Copying…');
  });

  test('one that failed says why, with Try again only where it may help', () => {
    const failed = { image: true, status: 'failed', problem: 'the disk is full' } as const;
    expect(draw({ ...failed, again: true })).toMatch(/role="alert"[^>]*>the disk is full.*aria-label="Try again: plan 2026.pdf"/);
    expect(draw(failed)).not.toContain('Try again');
  });

  test('a sent one is only shown', () => {
    expect(draw({}, false)).not.toContain('<button');
  });

  test('a direction mark in a name is written out', () => {
    expect(draw({ name: 'a\u202efdp.exe' })).toContain('title="a⟨U+202E⟩fdp.exe"');
  });
});
