import { describe, expect, it } from 'vitest';
import type { Agent, ExternalSession, Shell } from '@agent-board/daemon/protocol';
import { agentDeleteAsk, busyDeleteAsk, deleteLines, endingWith, needsConfirmation, sameDelete, type DeleteTargets, type PendingDelete } from './delete-plan';

const agent = (patch: Partial<Agent>) => ({ name: 'Ada', endedAt: null, ownsWorktree: true, cwd: '/w', ...patch }) as Agent;
const external = (patch: Partial<ExternalSession>) => ({ name: 'Ext', state: 'running', ...patch }) as ExternalSession;
const none: DeleteTargets = { agents: [], shells: [], externals: [], items: 0, connectors: 0 };

describe('needsConfirmation', () => {
  it('is not needed for items alone: undo covers them', () => {
    expect(needsConfirmation({ ...none, items: 3, connectors: 1 })).toBe(false);
  });
  it('is needed for any combination of items and a session, and for several sessions', () => {
    expect(needsConfirmation({ ...none, items: 1, externals: [external({ state: 'done' })] })).toBe(true);
    expect(needsConfirmation({ ...none, agents: [agent({ endedAt: 'x' }), agent({ endedAt: 'y' })] })).toBe(true);
  });
  it('is left to the session itself for a lone one', () => {
    expect(needsConfirmation({ ...none, agents: [agent({})] })).toBe(false);
  });
  it('is left to a lone running crew’s card, and needed for one with anything else or for several', () => {
    expect(needsConfirmation({ ...none, crews: ['Fix the flake'] })).toBe(false);
    expect(needsConfirmation({ ...none, items: 1, crews: ['Fix the flake'] })).toBe(true);
    expect(needsConfirmation({ ...none, crews: ['Fix the flake', 'Fix the flake'] })).toBe(true);
    expect(needsConfirmation({ ...none, agents: [agent({})], crews: ['Fix the flake'] })).toBe(true);
  });
});

describe('sameDelete', () => {
  const ask = (fields: Partial<PendingDelete> = {}): PendingDelete => ({ title: 'Stop this crew?', lines: ['“Fix the flake”'], confirm: 'Stop crew', run: () => {}, ...fields });

  it('takes two questions in the same words as one, where neither has a key', () => {
    expect(sameDelete(ask(), ask())).toBe(true);
    expect(sameDelete(ask(), ask({ lines: ['“Fix the build”'] }))).toBe(false);
  });
  it('tells two crews asked the same thing apart by their keys', () => {
    expect(sameDelete(ask({ key: 'crew:a' }), ask({ key: 'crew:b' }))).toBe(false);
    expect(sameDelete(ask({ key: 'crew:a' }), ask({ key: 'crew:a', lines: ['other words'] }))).toBe(true);
    expect(sameDelete(ask({ key: 'crew:a' }), ask())).toBe(false);
  });
});

describe('deleteLines', () => {
  it('says what happens to each kind, and that sessions cannot be undone', () => {
    const lines = deleteLines({
      items: 2,
      connectors: 0,
      agents: [agent({ name: 'Live' }), agent({ name: 'Done', endedAt: 'x' }), agent({ name: 'Folder', ownsWorktree: false, endedAt: 'x' })],
      shells: [{ name: 'Sh', live: true }],
      externals: [external({ name: 'Out' }), external({ name: 'Gone', state: 'done' })],
    }).join('\n');
    expect(lines).toContain('2 board items');
    expect(lines).toMatch(/Sh.*still has running shells/);
    expect(lines).toContain('Live is still running');
    expect(lines).toMatch(/Done.*worktree and branch/);
    expect(lines).toMatch(/Folder.*left as it is/);
    expect(lines).toMatch(/Out.*keeps running/);
    expect(lines).toMatch(/Gone.*taken off the board/);
    expect(lines).toMatch(/can't be undone/);
  });

  it('names each running crew a delete would stop, with what it was asked', () => {
    const lines = deleteLines({ ...none, items: 1, agents: [agent({ name: 'Live' })], crews: ['Fix the flake', 'Try a cache'] });
    expect(lines).toContain('1 board item deleted (undo brings them back).');
    expect(lines).toContain('The crew asked “Fix the flake” is stopped, and its card taken off the board. It can’t be started again.');
    expect(lines).toContain('The crew asked “Try a cache” is stopped, and its card taken off the board. It can’t be started again.');
    // Cards alone end no session.
    expect(deleteLines({ ...none, crews: ['Fix the flake', 'Try a cache'] }).join('\n')).not.toMatch(/sessions/);
  });

  it("says an agent's shells end with it, one in the singular", () => {
    const lines = deleteLines({ ...none, agents: [agent({ sessionId: 'a', name: 'Dev' }), agent({ sessionId: 'b', name: 'Solo' })], agentShells: new Map([['a', 2], ['b', 1]]) });
    expect(lines.join('\n')).toMatch(/Dev is still running.*Its 2 shells end with it\./);
    expect(lines.join('\n')).toMatch(/Solo.*Its shell ends with it\./);
  });
});

describe('an agent deleted with those that go with it', () => {
  const ended = '2026-11-20T00:00:00Z';
  const session = (sessionId: string, patch: Partial<Agent> = {}) =>
    agent({ sessionId, name: sessionId, ownsWorktree: false, huddle: null, reviewOf: null, shellSessionId: null, ...patch });
  const chat = session('chat', { endedAt: ended });
  const shellOf = (id: string) => ({ id: `shell-${id}`, owner: { kind: 'agent', id }, layout: { type: 'pane', id: `pane-${id}` }, endedPanes: [], position: 0 }) as unknown as Shell;

  it('asks when a helper of an ended chat is still running, and names it', () => {
    const helper = session('builder', { huddle: 'chat', ownsWorktree: true });
    expect(agentDeleteAsk(chat, [chat, helper], [])).toEqual({
      lines: ['chat: taken off the board; /w is left as it is.', 'builder is still running. It is ended too, and its worktree and branch are removed.'],
      confirm: 'Delete anyway',
    });
  });

  it('asks nothing when every helper has ended, or only another huddle has one running', () => {
    const helpers = [session('one', { huddle: 'chat', endedAt: ended }), session('two', { huddle: 'chat', endedAt: ended, ownsWorktree: true })];
    expect(agentDeleteAsk(chat, [chat, ...helpers, session('other', { huddle: 'elsewhere' })], [])).toBeUndefined();
  });

  it("names a running reviewer, the agent's own or a helper's, once", () => {
    const helper = session('builder', { huddle: 'chat', endedAt: ended });
    const own = session('own', { huddle: 'chat', reviewOf: 'chat' });
    const theirs = session('theirs', { reviewOf: 'builder' });
    expect(endingWith([chat, helper, own, theirs], ['chat'], []).map((each) => each.agent.name)).toEqual(['own', 'theirs']);
  });

  it("asks when only a helper's shell still runs, as it would end with no Undo", () => {
    const helper = session('builder', { huddle: 'chat', endedAt: ended });
    expect(agentDeleteAsk(chat, [chat, helper], [shellOf('builder')])?.lines).toContain('builder goes too. Its shell ends with it.');
  });

  it('names a running helper in the question a live or worktree-owning agent already asks', () => {
    const helper = session('builder', { huddle: 'chat' });
    expect(agentDeleteAsk(session('chat'), [helper], [])?.lines).toHaveLength(2);
    const owns = session('chat', { endedAt: ended, ownsWorktree: true });
    expect(agentDeleteAsk(owns, [owns], [])).toMatchObject({ confirm: 'Delete agent' });
    expect(agentDeleteAsk(owns, [owns, helper], [])).toMatchObject({ confirm: 'Delete anyway' });
  });

  it('says first what a terminal is running when the daemon answers busy, then what the delete does, in one question', () => {
    const busy = "chat's terminal is running node";
    expect(busyDeleteAsk(busy, chat, [chat], [])).toEqual({
      lines: [`${busy}. Deleting the agent stops that.`, 'chat: taken off the board; /w is left as it is.'],
      confirm: 'Delete anyway',
    });
    const helper = session('builder', { huddle: 'chat' });
    expect(busyDeleteAsk(busy, chat, [chat, helper], []).lines.slice(2)).toEqual(['builder is still running. It is ended too.']);
  });

  it('names them in the question about a selection, but not one that is selected itself', () => {
    const helper = session('builder', { huddle: 'chat' });
    const reviewer = session('reviewer', { reviewOf: 'builder' });
    const all = [chat, helper, reviewer];
    const text = (agents: Agent[]) => deleteLines({ ...none, agents, items: 1, endingToo: endingWith(all, agents.map((each) => each.sessionId), []) }).join('\n');
    expect(text([chat])).toMatch(/builder is still running\. It is ended too\.\nreviewer is still running\. It is ended too\./);
    expect(text([chat, helper])).not.toMatch(/builder is still running\. It is ended too/);
    expect(text([chat, helper])).toContain('reviewer is still running. It is ended too.');
  });
});
