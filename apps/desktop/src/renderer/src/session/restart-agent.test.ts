import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { canRestart, canRestartLive, exitText, WakeBusyConfirm } from './RestartAgent';

const agent = (fields: Partial<Agent>): Agent =>
  ({ harness: 'claude', state: 'done', endedAt: '2026-10-11T12:00:00.000Z', exitCode: 0, reviewOf: null, shellHarness: null, ...fields }) as Agent;

describe('restarting an ended agent', () => {
  it('is offered for an agent that ended, not one still running or stopped by a restart (which has Resume)', () => {
    expect(canRestart(agent({}))).toBe(true);
    expect(canRestart(agent({ state: 'failed', exitCode: 1 }))).toBe(true);
    expect(canRestart(agent({ state: 'running', endedAt: null }))).toBe(false);
    expect(canRestart(agent({ state: 'stopped-by-restart' }))).toBe(false);
  });

  it('is not offered once its worktree was cleaned up: it has nowhere to start', () => {
    expect(canRestart(agent({ cleanedUp: { at: '2026-12-22T10:00:00.000Z' } }))).toBe(false);
  });

  it('is not offered for a reviewer, whose round ended with it', () => {
    expect(canRestart(agent({ reviewOf: 'implementer' }))).toBe(false);
    // Not while its harness runs by hand in the shell its pane dropped into.
    expect(canRestart(agent({ shellHarness: 'claude' }))).toBe(false);
  });

  it('can stop and restart a running agent in place, except a reviewer, whose restart the daemon refuses', () => {
    expect(canRestartLive(agent({ state: 'running', endedAt: null }))).toBe(true);
    expect(canRestartLive(agent({ state: 'running', endedAt: null, reviewOf: 'implementer' }))).toBe(false);
    expect(canRestartLive(agent({ state: 'running', endedAt: null, shellHarness: 'claude' }))).toBe(false);
    expect(canRestartLive(agent({}))).toBe(false);
  });

  it('says how its process went, with the code only when it is not 0', () => {
    expect(exitText(agent({ state: 'done' }))).toBe('Done. Wake carries on this conversation.');
    expect(exitText(agent({ state: 'failed', exitCode: 1 }))).toBe('Exited on an error (code 1). Wake carries on this conversation.');
    expect(exitText(agent({ state: 'failed', exitCode: 0 }))).toBe('Exited on an error. Wake carries on this conversation.');
  });
});

describe('the busy-shell confirm', () => {
  it("says what waking does to the shell's command, as the board's confirm does, and offers Wake anyway", () => {
    const html = renderToStaticMarkup(createElement(WakeBusyConfirm, { message: 'its shell is running something', pending: false, onWake: () => {}, onCancel: () => {} }));
    expect(html).toContain('its shell is running something. Waking the agent ends it. Wake it anyway?');
    expect(html).toContain('Wake anyway');
    expect(html).toContain('Cancel');
  });
});
