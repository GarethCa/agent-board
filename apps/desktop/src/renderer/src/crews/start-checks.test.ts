import { describe, expect, it } from 'vitest';
import type { BoardItem, LibraryPrefab, Zone, ZoneTracker } from '@agent-board/daemon/protocol';
import { crewQueues, crewStartBlock, runsAgain, takesQueue, takesTicket, ticketLookupHint, ticketStartBlock } from './start-checks';

const zone = (fields: Partial<Zone> = {}): Zone => ({ id: 'z1', name: 'web', repoRoot: '/code/web', defaultRepo: null, tracker: null, ...fields }) as Zone;
const group = zone({ id: 'g1', name: 'Local Banking', repoRoot: null });
const linear = { provider: 'linear', scope: 'team-1', project: null } as unknown as ZoneTracker;

describe('the crew prompt’s Start', () => {
  it('starts once every box it shows is filled in', () => {
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: 'Add a footer', ticket: undefined })).toBeUndefined();
    expect(crewStartBlock({ zones: [group], zone: group, repo: '/code/bank', prompt: 'Add a footer', ticket: undefined })).toBeUndefined();
  });

  it('says to choose a repo, next to the Repo box, in a group with none', () => {
    expect(crewStartBlock({ zones: [group], zone: group, repo: undefined, prompt: 'Add a footer', ticket: undefined })).toEqual({
      box: 'repo',
      reason: 'Local Banking has no repo: choose the one it works in.',
    });
  });

  it('asks for the prompt when it shows no ticket box', () => {
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: '  ', ticket: undefined })).toEqual({ box: 'work', reason: 'Say what it should do.' });
  });

  it('starts a prefab that takes a ticket on its ticket alone, with no tracker linked, and never without it', () => {
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: '', ticket: 'ABC-12' })).toBeUndefined();
    const noTicket = { box: 'work', reason: 'Give it its ticket.' };
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: '', ticket: '' })).toEqual(noTicket);
    // Its ticket is its work: a prompt doesn't stand in for it, nor do a clock's ticks.
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: 'Add a footer', ticket: ' ' })).toEqual(noTicket);
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: '', ticket: '', runsAgain: true })).toEqual(noTicket);
  });

  it('asks for a zone when the board has none', () => {
    expect(crewStartBlock({ zones: [], zone: undefined, repo: undefined, prompt: 'Add a footer', ticket: undefined })?.box).toBe('zone');
  });
});

describe('a prefab that takes a queue', () => {
  const item = (id: string, zoneId: string | null, data: Record<string, unknown>) => ({ id, kind: 'queue', zoneId, data }) as unknown as BoardItem;
  const items = [
    item('q1', 'z1', { title: 'web jobs', audience: 'agents' }),
    item('q2', 'z1', { title: 'To look at', audience: 'user' }),
    item('q3', 'z2', { title: 'api jobs', audience: 'agents' }),
    item('q4', 'z1', { title: 'Paused', audience: 'agents', noAgents: true }),
    { ...item('n1', 'z1', {}), kind: 'sticky' } as BoardItem,
  ];

  it('knows a queue or a clock makes a crew that runs again', () => {
    expect(takesQueue({ inputs: [{ id: 'jobs', kind: 'queue' }] } as Pick<LibraryPrefab, 'inputs'>)).toBe(true);
    expect(takesQueue({ inputs: [{ id: 'issue', kind: 'ticket' }] } as Pick<LibraryPrefab, 'inputs'>)).toBe(false);
    expect(runsAgain({ inputs: [{ id: 'morning', kind: 'clock' }] } as Pick<LibraryPrefab, 'inputs'>)).toBe(true);
    expect(runsAgain({ inputs: [{ id: 'jobs', kind: 'queue' }] } as Pick<LibraryPrefab, 'inputs'>)).toBe(true);
    expect(runsAgain({ inputs: [{ id: 'issue', kind: 'ticket' }] } as Pick<LibraryPrefab, 'inputs'>)).toBe(false);
  });

  it('offers the agents’ queues in its zone', () => {
    expect(crewQueues(items, 'z1')).toEqual([{ id: 'q1', title: 'web jobs' }]);
    expect(crewQueues(items, 'z2')).toEqual([{ id: 'q3', title: 'api jobs' }]);
    expect(crewQueues(items, undefined)).toEqual([]);
  });

  it('starts with its queue picked and no prompt: its jobs are its work', () => {
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: '', ticket: undefined, queue: 'q1', runsAgain: true })).toBeUndefined();
  });

  it('says to add a queue when its zone has none for agents', () => {
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: 'Triage', ticket: undefined, queue: null, runsAgain: true })).toEqual({
      box: 'queue',
      reason: 'web has no queue for agents: add one first.',
    });
  });

  it('starts a crew with a clock on no prompt', () => {
    expect(crewStartBlock({ zones: [zone()], zone: zone(), repo: undefined, prompt: '', ticket: undefined, runsAgain: true })).toBeUndefined();
  });
});

describe('the New ticket sheet’s Start ticket', () => {
  const filled = { zones: [group], zone: group, repo: '/code/bank', prompt: '', ticket: 'ABC-12', preset: true };

  it('starts in a group with no repo once its repo is chosen', () => {
    expect(ticketStartBlock(filled)).toBeUndefined();
    expect(ticketStartBlock({ ...filled, repo: undefined })?.box).toBe('repo');
  });

  it('says to pick its helpers when no preset is picked', () => {
    expect(ticketStartBlock({ ...filled, preset: false })).toEqual({ box: 'helpers', reason: 'Pick its helpers.' });
  });

  it('wants its ticket or its prompt', () => {
    expect(ticketStartBlock({ ...filled, ticket: ' ' })?.box).toBe('work');
    expect(ticketStartBlock({ ...filled, ticket: '', prompt: 'Add a footer' })).toBeUndefined();
  });
});

describe('a prefab that takes a ticket', () => {
  const prefab = (fields: Partial<LibraryPrefab>) => ({ onBoard: 'card', ...fields }) as LibraryPrefab;

  it('is one drafted with a ticket input', () => {
    expect(takesTicket(prefab({ inputs: [{ id: 'prompt', kind: 'prompt' }, { id: 'ticket', kind: 'ticket' }] }))).toBe(true);
    expect(takesTicket(prefab({ inputs: [{ id: 'prompt', kind: 'prompt' }] }))).toBe(false);
    expect(takesTicket(prefab({}))).toBe(false);
  });
});

describe('the look-it-up hint', () => {
  it('says the agent looks a typed ticket up itself when no zone reads issues', () => {
    expect(ticketLookupHint([zone(), group], 'ABC-12')).toMatch(/looks it up itself/);
  });

  it('says nothing with no ticket typed, or with a tracker linked', () => {
    expect(ticketLookupHint([zone()], '')).toBeUndefined();
    expect(ticketLookupHint([zone({ tracker: linear }), group], 'ABC-12')).toBeUndefined();
  });
});
