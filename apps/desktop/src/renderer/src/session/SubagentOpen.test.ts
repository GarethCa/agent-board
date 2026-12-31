import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { Agent, PermissionPrompt, Subagent } from '@agent-board/daemon/protocol';
import { FixedNow } from '../inbox/use-now';
import { SubagentList, SubagentOutput } from './SubagentOpen';

const NOW = Date.parse('2026-01-01T10:01:00.000Z');
const sub = (id: string, more: Partial<Subagent> = {}): Subagent => ({ id, type: 'Explore', state: 'running', startedAt: '2026-01-01T10:00:00.000Z', endedAt: null, result: null, description: `Task ${id}`, ...more });
const done = { state: 'done', endedAt: '2026-01-01T10:00:30.000Z' } as const;
const ASKED = { id: 'p', toolName: 'Bash', toolInput: { command: 'rm -rf build' }, subagent: { id: '1', type: 'Explore' }, heldUntil: '2026-01-01T10:05:00.000Z', questions: null, plan: null, sessionGrant: null } as unknown as PermissionPrompt;

const draw = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(createElement(FixedNow.Provider, { value: NOW }, element));
interface Drawn {
  harness?: 'claude' | 'codex';
  permissions?: PermissionPrompt[];
  terminal?: boolean;
  from?: number;
}
const output = (subagent: Subagent, { harness = 'claude', permissions = [], terminal = true, from }: Drawn = {}) =>
  draw(
    createElement(SubagentOutput, {
      agent: { sessionId: 's', harness, permissions } as unknown as Agent,
      subagent,
      back: from === undefined ? undefined : { count: from, go: () => {} },
      onClose: () => {},
      onShowTerminal: terminal ? () => {} : undefined,
    }),
  );
const needs = { state: 'needs-permission', doing: { tool: 'Bash', detail: 'rm -rf build' } } as const;

describe("a subagent's open box", () => {
  test('names it, with its time and what it is doing, and a way out', () => {
    const html = output(sub('1', { doing: { tool: 'Read', detail: 'api.ts' } }));
    expect(html).toContain('Task 1');
    expect(html).toContain('Reading api.ts');
    expect(html).toContain('aria-label="Close"');
    expect(html).not.toContain('>All');
  });

  test('opened from the list, it has a way back to it', () => {
    expect(output(sub('1'), { from: 7 })).toContain('All 7');
  });

  test('has what it asks, whole, with Allow and Deny', () => {
    const html = output(sub('1', needs), { permissions: [ASKED] });
    expect(html).toContain('rm -rf build');
    expect(html).toContain('aria-label="Allow Bash"');
    expect(html).toContain('aria-label="Deny Bash"');
    expect(html).not.toContain('Needs you: ');
  });

  test('has no answers to what another asks, nor where the chat keeps the question', () => {
    expect(output(sub('2'), { permissions: [ASKED] })).not.toContain('Allow');
    const html = output(sub('1', needs), { permissions: [ASKED], terminal: false });
    expect(html).not.toContain('Allow');
    expect(html).toContain('Needs you: run rm -rf build');
  });

  test("says why a Codex one shows no steps, and shows its answer once it's done", () => {
    expect(output(sub('1'), { harness: 'codex' })).toContain('show a subagent');
    const html = output(sub('1', { ...done, result: 'It is in **api.ts**.' }), { harness: 'codex' });
    expect(html).toContain('<strong>api.ts</strong>');
    expect(output(sub('1', done), { harness: 'codex' })).toContain('It ended without an answer.');
  });
});

test('the list has every one of them, those that need you first', () => {
  const standing = [sub('1'), sub('2', done), sub('3', needs)].map((latest) => ({ subagent: latest, latest }));
  const html = draw(createElement(SubagentList, { standing, onOpen: () => {}, onClose: () => {} }));
  expect([...html.matchAll(/<b>(Task \d)<\/b>/g)].map(([, name]) => name)).toEqual(['Task 3', 'Task 1', 'Task 2']);
});
