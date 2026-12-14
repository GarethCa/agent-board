import { describe, expect, it } from 'vitest';
import type { Agent, Board, BoardItem, OpenPullRequest, Shell, Zone } from '@agent-board/daemon/protocol';
import { boardOfSubject, BOARDS_GROUP, fuzzyMatch, pullRequestsNote, RECENT_LIMIT, SETTINGS_LIMIT, CREWS_GROUP, FILTERS_GROUP, newAgentLeads, parseFilters, sideBySide, spotlightGroups, spotlightStep, type SpotlightRow } from './spotlight-results';
import type { ReviewedPullRequest } from '../review/reviews';

const zone = (id: string, name: string): Zone => ({ id, name, color: '#3b5bdb' }) as Zone;

const agent = (name: string, more: Partial<Agent> = {}): Agent =>
  ({
    sessionId: `s-${name}`,
    name,
    zoneId: 'z1',
    branch: name.toLowerCase().replaceAll(' ', '-'),
    state: 'running',
    endedAt: null,
    exitCode: null,
    permissions: [],
    seen: false,
    flag: null,
    ledBy: null,
    ask: null,
    plan: null,
    issue: null,
    lastMessage: null,
    compactingSince: null,
    finishedAt: null,
    createdAt: '2026-10-01T10:00:00.000Z',
    purpose: null,
    status: null,
    pullRequests: [],
    docs: [],
    records: [],
    guessedDoc: null,
    ...more,
  }) as Agent;

const shell = (name: string, more: Partial<Shell> = {}): Shell =>
  ({ id: `sh-${name}`, name, zoneId: 'z1', owner: null, cwd: '/code/web', createdAt: '2026-10-01T09:00:00.000Z', ...more }) as Shell;

const zones = [zone('z1', 'agent-board'), zone('z2', 'website')];
const names = (rows: readonly SpotlightRow[]) => rows.map((row) => row.name);

describe('spotlightGroups before anything is typed', () => {
  it('shows the agents that need you, then the others most recently active, then the zones', () => {
    const asking = agent('Review 202', { state: 'waiting', ask: { question: 'Approve the push?' } as Agent['ask'] });
    const older = agent('Theme packs', { createdAt: '2026-10-01T08:00:00.000Z' });
    const newer = agent('Master', { finishedAt: '2026-10-02T08:00:00.000Z' });
    const groups = spotlightGroups('', { agents: [older, asking, newer], shells: [], zones, shows: 'turns' });

    expect(groups.map((group) => group.label)).toEqual(['Needs you', 'Recent', 'Zones']);
    expect(names(groups[0]!.rows)).toEqual(['Review 202']);
    expect(groups[0]!.rows[0]!.sub).toBe('Question: Approve the push?');
    expect(names(groups[1]!.rows)).toEqual(['Master', 'Theme packs']);
    expect(names(groups[2]!.rows)).toEqual(['agent-board', 'website']);
  });

  it('says what a waiting agent last asked in its terminal, on one line, without its zone beside Recent', () => {
    const asking = agent('Pick a database', { state: 'waiting', lastMessage: 'Which database should I use,\nPostgres or SQLite?' });
    const [needing] = spotlightGroups('', { agents: [asking], shells: [], zones, shows: 'turns' });
    expect(needing!.rows[0]!.sub).toBe('Which database should I use, Postgres or SQLite?');
  });

  it('leaves out a seen ask, empty groups, and a shell that is another window’s tab', () => {
    const seen = agent('Seen ask', { state: 'waiting', seen: true });
    const tab = shell('Tab', { owner: { kind: 'agent', id: 's-x' } as Shell['owner'] });
    const groups = spotlightGroups('', { agents: [seen], shells: [tab, shell('Loose dev', { zoneId: null })], zones: [], shows: 'turns' });
    expect(groups.map((group) => group.label)).toEqual(['Recent']);
    expect(names(groups[0]!.rows)).toEqual(['Seen ask', 'Loose dev']);
    expect(groups[0]!.rows[1]!.sub).toBe('Loose · /code/web');
  });

  it(`keeps Recent to the ${RECENT_LIMIT} most recent`, () => {
    const many = Array.from({ length: RECENT_LIMIT + 3 }, (_, index) => agent(`Agent ${index}`, { createdAt: `2026-10-0${index + 1}T00:00:00.000Z` }));
    const [recent] = spotlightGroups('', { agents: many, shells: [], zones: [], shows: 'turns' });
    expect(recent!.rows).toHaveLength(RECENT_LIMIT);
    expect(recent!.rows[0]!.name).toBe(`Agent ${RECENT_LIMIT + 2}`);
  });
});

describe('spotlightGroups once something is typed', () => {
  it('flattens into one ranked list of sessions and zones, a match in the name first', () => {
    const byName = agent('Docs revisions', { zoneId: 'z2' });
    const byBranch = agent('Nightly', { branch: 'revis-cleanup' });
    const groups = spotlightGroups('revis', { agents: [byBranch, byName, agent('Other')], shells: [shell('revision-tools')], zones, shows: 'turns' });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.label).toBeUndefined();
    expect(names(groups[0]!.rows)).toEqual(['revision-tools', 'Docs revisions', 'Nightly']);
  });

  it('marks where the name matched', () => {
    const [group] = spotlightGroups('rev', { agents: [agent('Docs revisions')], shells: [], zones, shows: 'turns' });
    expect(group!.rows[0]!.marks).toEqual([5, 6, 7]);
  });

  it('finds a session by its issue, branch, zone or what it asks', () => {
    const sources = {
      agents: [
        agent('One', { issue: { provider: 'linear', id: 'ABC-211', title: 'x', url: 'https://x' } }),
        agent('Two', { branch: 'feature/rename-things' }),
        agent('Three', { zoneId: 'z2' }),
        agent('Four', { state: 'waiting', ask: { question: 'Which database?' } as Agent['ask'] }),
      ],
      shells: [],
      zones,
      shows: 'turns' as const,
    };
    const found = (query: string) => names(spotlightGroups(query, sources)[0]?.rows ?? []);
    expect(found('abc-211')).toEqual(['One']);
    expect(found('rename-things')).toEqual(['Two']);
    expect(found('websi')).toEqual(['website', 'Three']);
    expect(found('database')).toEqual(['Four']);
  });

  it('finds what an agent says only by a whole run of letters, not scattered ones', () => {
    const chatty = agent('One', { lastMessage: 'Refactored the event loop, then verified it' });
    expect(spotlightGroups('rfv', { agents: [chatty], shells: [], zones, shows: 'turns' })).toEqual([]);
    expect(names(spotlightGroups('event loop', { agents: [chatty], shells: [], zones, shows: 'turns' })[0]!.rows)).toEqual(['One']);
  });

  it('is empty when nothing matches', () => {
    expect(spotlightGroups('zzzz', { agents: [agent('One')], shells: [], zones, shows: 'turns' })).toEqual([]);
  });
});

const pr = (number: number, title: string) => ({ number, title, state: 'OPEN', url: `https://example.com/pull/${number}` }) as unknown as NonNullable<Agent['pullRequests']>[number];
const issue = (id: string, title: string): Agent['issue'] => ({ provider: 'linear', id, title, url: 'https://x' });
const typed = (query: string, agents: Agent[], shells: Shell[] = []) => spotlightGroups(query, { agents, shells, zones, shows: 'turns' });
const only = (query: string, agents: Agent[], shells: Shell[] = []) => typed(query, agents, shells)[0]?.rows ?? [];

describe('what an agent says it is for', () => {
  it('is the sub line, in place of its zone and branch', () => {
    const [recent] = typed('', [agent('Quiet hours', { purpose: 'Hooks go quiet outside work hours' }), agent('Plain')]);
    expect(recent!.rows.map(({ sub, purpose }) => [sub, purpose])).toEqual([
      ['Hooks go quiet outside work hours', true],
      ['agent-board · plain', undefined],
    ]);
  });

  it('gives way to what an agent asks while it needs you', () => {
    const asking = agent('Asking', { state: 'waiting', purpose: 'Something', ask: { question: 'Push?' } as Agent['ask'] });
    expect(typed('', [asking])[0]!.rows[0]!.sub).toBe('Question: Push?');
    expect(typed('push', [asking])[0]!.rows[0]!.sub).toBe('agent-board · Question: Push?');
  });
});

describe('what a reviewer reviews', () => {
  const surface = { kind: 'pr', repo: 'acme/payments', number: 418 } as const;
  const reviewedRows = (round: number | 'reviewing' | 'failed', agents = [agent('Reviewer', { purpose: 'Reviews the retry fix' })]) =>
    spotlightGroups('', {
      agents,
      shells: [],
      zones,
      shows: 'turns',
      reviewed: new Map<string, ReviewedPullRequest>([['s-Reviewer', typeof round === 'number' ? { surface, status: 'ready', findings: round } : { surface, status: round }]]),
    })[0]!.rows;

  it('is the sub line, with its findings once written, in place of what it is for', () => {
    expect(reviewedRows(3)[0]!.sub).toBe('agent-board · reviewed #418 · 3 findings');
    expect(reviewedRows(1)[0]!.sub).toBe('agent-board · reviewed #418 · 1 finding');
    expect(reviewedRows('reviewing')[0]!.sub).toBe('agent-board · reviewing #418');
    expect(reviewedRows('failed')[0]!.sub).toBe('agent-board · review failed #418');
    expect(reviewedRows(3)[0]!.purpose).toBeUndefined();
  });

  it('gives way to what it asks while it needs you', () => {
    const asking = agent('Reviewer', { state: 'waiting', ask: { question: 'Post the findings?' } as Agent['ask'] });
    expect(reviewedRows(3, [asking])[0]!.sub).toBe('Question: Post the findings?');
  });
});

describe('ranking a match by the field it is in', () => {
  // Each agent holds "overview" in one field only, at the start and not the whole field, so only the weights differ.
  const holding = {
    name: agent('Overview'),
    issue: agent('A', { issue: issue('OVERVIEW-1', 'x') }),
    desc: agent('B', { purpose: 'overview window' }),
    branch: agent('C', { branch: 'overview-x' }),
    prTitle: agent('D', { pullRequests: [pr(9, 'overview later')] }),
    status: agent('E', { status: { summary: 'overview next' } as Agent['status'] }),
    said: agent('F', { lastMessage: 'overview done' }),
  };

  it('ranks the name, then the issue, description, branch, PR title, status line and what it said', () => {
    const shuffled = [holding.said, holding.prTitle, holding.branch, holding.name, holding.status, holding.desc, holding.issue];
    expect(names(only('overview', shuffled))).toEqual(['Overview', 'A', 'B', 'C', 'D', 'E', 'F']);
  });

  it('ranks a PR number with the issue, above the description', () => {
    const byNumber = agent('Numbered', { pullRequests: [pr(571, 'Hooks')] });
    const byDesc = agent('Described', { purpose: 'follow up #571' });
    expect(names(only('#571', [byDesc, byNumber]))).toEqual(['Numbered', 'Described']);
  });

  it('matches a PR number only as a whole run', () => {
    expect(only('51', [agent('Numbered', { pullRequests: [pr(571, 'Hooks')] })])).toEqual([]);
  });
});

describe('the labelled snippet of why a row matched', () => {
  it('names the field and marks the words, for a match outside the name', () => {
    const rows = only('overview', [
      agent('Numbered', { pullRequests: [pr(596, 'Overview window')] }),
      agent('Described', { purpose: 'Draws the overview' }),
      agent('Branched', { branch: 'fix-overview' }),
      agent('Talked', { lastMessage: 'the overview is done' }),
      agent('Busy', { status: { summary: 'on the overview' } as Agent['status'] }),
    ]);
    expect(Object.fromEntries(rows.map((row) => [row.name, row.snippet]))).toEqual({
      Described: { label: 'desc', text: 'Draws the overview', marks: [10, 11, 12, 13, 14, 15, 16, 17] },
      Branched: { label: 'branch', text: 'fix-overview', marks: [4, 5, 6, 7, 8, 9, 10, 11] },
      Numbered: { label: 'PR', text: '#596 Overview window', marks: [5, 6, 7, 8, 9, 10, 11, 12] },
      Busy: { label: 'status', text: 'on the overview', marks: [7, 8, 9, 10, 11, 12, 13, 14] },
      Talked: { label: 'said', text: 'the overview is done', marks: [4, 5, 6, 7, 8, 9, 10, 11] },
    });
  });

  it('marks a PR number in its snippet', () => {
    expect(only('#596', [agent('Numbered', { pullRequests: [pr(596, 'Overview window')] })])[0]!.snippet).toEqual({
      label: 'PR',
      text: '#596 Overview window',
      marks: [0, 1, 2, 3],
    });
  });

  it('is left out when the name matched best, which keeps its usual sub line', () => {
    const [row] = only('quiet', [agent('Quiet hours', { lastMessage: 'quiet now', purpose: 'Hooks go quiet' })]);
    expect(row!.snippet).toBeUndefined();
    expect(row!.sub).toBe('Hooks go quiet');
  });

  it('starts at a word near the match in a long field, after an ellipsis', () => {
    const said = 'I have finished the first pass over the code and rebased on the hooks branch';
    const [row] = only('rebased', [agent('Long', { lastMessage: said })]);
    expect(row!.snippet!.text.startsWith('…')).toBe(true);
    expect(row!.snippet!.text.endsWith('rebased on the hooks branch')).toBe(true);
    const marked = row!.snippet!.marks.map((at) => row!.snippet!.text[at]).join('');
    expect(marked).toBe('rebased');
  });
});

describe('colon prefixes', () => {
  it('reads each prefix, its value to the next space, and the words left', () => {
    expect(parseFilters('zone:hiit review')).toEqual({ filters: [{ prefix: 'zone:', value: 'hiit' }], rest: 'review' });
    expect(parseFilters('pr: Issue:ABC-1 docs')).toEqual({
      filters: [
        { prefix: 'pr:', value: '' },
        { prefix: 'issue:', value: 'ABC-1' },
      ],
      rest: 'docs',
    });
    expect(parseFilters('plain words')).toEqual({ filters: [], rest: 'plain words' });
  });

  it('lists the filters for a lone colon, and those a started name fits', () => {
    const [group] = typed(':', [agent('One')]);
    expect(group!.label).toBe(FILTERS_GROUP);
    expect(names(group!.rows)).toEqual(['zone:', 'pr:', 'issue:']);
    expect(names(typed(':zo', [agent('One')])[0]!.rows)).toEqual(['zone:']);
  });

  it('keeps the sessions in a zone, ranked by the words left', () => {
    const inSite = [agent('Site review', { zoneId: 'z2' }), agent('Site deploy', { zoneId: 'z2' })];
    const sources = [...inSite, agent('Board review')];
    expect(names(only('zone:webs review', sources, [shell('web shell', { zoneId: 'z2' })]))).toEqual(['Site review']);
    expect(names(only('zone:website', sources, [shell('web shell', { zoneId: 'z2' })])).sort()).toEqual(['Site deploy', 'Site review', 'web shell']);
  });

  it('keeps agents with a pull request, by its number or title, with the PR as the snippet', () => {
    const agents = [agent('Hooks', { pullRequests: [pr(571, 'Hooks go quiet')] }), agent('Overview', { pullRequests: [pr(596, 'Overview window')] }), agent('None')];
    expect(names(only('pr:', agents)).sort()).toEqual(['Hooks', 'Overview']);
    expect(names(only('pr:#571', agents))).toEqual(['Hooks']);
    expect(names(only('pr:overview', agents))).toEqual(['Overview']);
    expect(only('pr:571', agents)[0]!.snippet).toEqual({ label: 'PR', text: '#571 Hooks go quiet', marks: [] });
  });

  it('keeps agents on an issue, by its id or title, and no shells', () => {
    const agents = [agent('One', { issue: issue('ABC-12', 'Login page') }), agent('Two', { issue: issue('ABC-99', 'Billing') }), agent('Three')];
    expect(names(only('issue:abc-12', agents, [shell('abc-12 shell')]))).toEqual(['One']);
    expect(names(only('issue:billing', agents))).toEqual(['Two']);
    expect(only('issue:zzz', agents)).toEqual([]);
  });
});

describe('spotlightGroups and settings', () => {
  const settingRows = (query: string, simplified = false) =>
    spotlightGroups(query, { agents: [], shells: [], zones, shows: 'turns', simplified }).find((group) => group.label === 'Settings')?.rows ?? [];

  it('lists the settings that match after the sessions and zones, under Settings', () => {
    const groups = spotlightGroups('appear', { agents: [agent('Appearance pass')], shells: [], zones, shows: 'turns' });
    expect(groups.map((group) => group.label)).toEqual([undefined, 'Settings']);
    expect(names(groups[0]!.rows)).toEqual(['Appearance pass']);
    expect(groups[1]!.rows).toEqual([
      { key: 'setting:general.appearance', subject: { kind: 'setting', pane: 'general.appearance' }, name: 'Appearance', sub: 'Settings · General', marks: [0, 1, 2, 3, 4, 5] },
    ]);
  });

  it('finds a control by its label, opening its section, and by the other words it goes by, best first', () => {
    expect(settingRows('path').map((row) => [row.name, row.sub, row.subject])).toEqual([
      // The earlier match ranks first, as for a session.
      ['Codex path', 'Settings · Advanced › Programs', { kind: 'setting', pane: 'advanced.programs' }],
      ['Claude path', 'Settings · Advanced › Programs', { kind: 'setting', pane: 'advanced.programs' }],
    ]);
    // Only the label's letters are marked: a match in its other words marks none.
    expect(settingRows('dark').map((row) => [row.name, row.marks])).toEqual([['Mode', []]]);
  });

  it("finds a group's sections by the group's name, as the Settings window's search does", () => {
    expect(settingRows('advanced').map((row) => row.subject)).toEqual(
      // Equal matches, so by name: Background service, Command line, Held hand-offs, Programs, Terminals, the first five.
      ['service', 'cli', 'handoffs', 'programs', 'terminals'].map((section) => ({ kind: 'setting', pane: `advanced.${section}` })),
    );
    expect(names(settingRows('accounts'))).toEqual(['Other terminals']);
  });

  it('matches settings only by a whole run of letters, and lists at most a few', () => {
    expect(settingRows('apprnc')).toEqual([]);
    expect(settingRows('s').length).toBe(SETTINGS_LIMIT);
  });

  it('leaves out the settings only the Simplified design draws, under Classic', () => {
    expect(names(settingRows('technical'))).toEqual([]);
    expect(names(settingRows('technical', true))).toEqual(['Show technical details']);
  });

  it("leaves out Classic's Agent notes section under the Simplified design, and lists it under Classic", () => {
    expect(names(settingRows('agent notes'))).toContain('Agent notes');
    expect(names(settingRows('agent notes', true))).not.toContain('Agent notes');
    expect(names(settingRows('terminal card', true))).toEqual([]);
  });

  it('lists no agent sidebar choice under either design', () => {
    expect(names(settingRows('agent sidebar'))).not.toContain('Agent sidebar');
    expect(names(settingRows('agent sidebar', true))).not.toContain('Agent sidebar');
  });

  it('lists no settings before anything is typed', () => {
    expect(spotlightGroups('', { agents: [], shells: [], zones: [], shows: 'turns' })).toEqual([]);
  });
});

describe('spotlightGroups and windows', () => {
  const docs = agent('Docs', { sessionId: 's-docs', branch: 'margins-docs' });
  const api = agent('API', { sessionId: 's-api' });
  const other = agent('Other', { sessionId: 's-other' });
  const windows = [
    { kind: 'session' as const, id: 's-api', title: 'API', placement: 'docked' as const },
    { kind: 'session' as const, id: 's-docs', title: 'Docs', placement: 'shown' as const },
  ];
  const sources = { agents: [docs, api, other], shells: [], zones, shows: 'turns' as const, windows, simplified: true };

  it('lists open windows before minimised ones, first, and not again below', () => {
    const groups = spotlightGroups('', sources);
    expect(groups.map((group) => group.label)).toEqual(['Windows', 'Recent', 'Zones']);
    expect(names(groups[0]!.rows)).toEqual(['Docs', 'API']);
    expect(groups[0]!.rows.map((row) => row.window)).toEqual(['shown', 'docked']);
    expect(groups[0]!.rows.map((row) => row.sub.split(' · ')[0])).toEqual(['Open', 'Minimised']);
    expect(names(groups[1]!.rows)).toEqual(['Other']);
  });

  it('puts a matching window above the other matches, and keeps one that matched only by its branch below', () => {
    const [windowsGroup, ...rest] = spotlightGroups('doc', sources);
    expect(windowsGroup!.label).toBe('Windows');
    expect(names(windowsGroup!.rows)).toEqual(['Docs']);
    expect(rest.flatMap((group) => group.rows).some((row) => row.key === 'agent:s-docs')).toBe(false);
    const byBranch = spotlightGroups('margins', sources);
    expect(byBranch.some((group) => group.label === 'Windows')).toBe(false);
    expect(names(byBranch[0]!.rows)).toEqual(['Docs']);
  });

  it('lists the window of the session the view shows last, so ↵ lands on another', () => {
    const [group] = spotlightGroups('', { ...sources, current: 's-docs' });
    expect(names(group!.rows)).toEqual(['API', 'Docs']);
  });

  it('lists no windows under Classic, whose dock holds them', () => {
    const groups = spotlightGroups('', { ...sources, simplified: false });
    expect(groups.some((group) => group.label === 'Windows')).toBe(false);
    expect(names(groups.flatMap((group) => group.rows))).toEqual(expect.arrayContaining(['Docs', 'API']));
  });
});

describe('the Crews group', () => {
  const sources = { agents: [], shells: [], zones: [], shows: 'turns' as const, canStartAgent: true, prefabs: [{ name: 'Implementer + reviewer', purpose: 'Build and review' }, { name: 'Spike + reviewer', purpose: 'Try an idea' }] };
  const crews = (query: string, more: object = {}) => spotlightGroups(query, { ...sources, ...more }).find((group) => group.label === CREWS_GROUP)?.rows.map((row) => row.subject);

  it('finds prefabs by name and what they are for, and the library, in either design, only once something is typed', () => {
    expect(crews('')).toBeUndefined();
    expect(crews('spike')).toEqual([{ kind: 'crew', prefab: 'Spike + reviewer' }]);
    expect(crews('try an')).toEqual([{ kind: 'crew', prefab: 'Spike + reviewer' }]);
    expect(crews('library')).toEqual([{ kind: 'crew', prefab: null }]);
    expect(crews('describe')).toEqual([{ kind: 'crew', prefab: null, describe: true }]);
    expect(crews('crew', { simplified: true })).toEqual(expect.arrayContaining([{ kind: 'crew', prefab: 'Implementer + reviewer' }, { kind: 'crew', prefab: null }]));
  });

  it('leads with a crew that matches, so ↵ opens it, and New agent named … with no crew to find', () => {
    expect(newAgentLeads(spotlightGroups('spike', sources))).toBe(false);
    expect(spotlightGroups('spike', sources)[0]!.rows[0]!.subject).toEqual({ kind: 'crew', prefab: 'Spike + reviewer' });
    expect(newAgentLeads(spotlightGroups('zzz', sources))).toBe(true);
    // In what a crew is for, but not its name: it is listed, and an agent can still be named that.
    expect(crews('try an')).toEqual([{ kind: 'crew', prefab: 'Spike + reviewer' }]);
    expect(newAgentLeads(spotlightGroups('try an', sources))).toBe(true);
  });

  it('lists none where no crew could start', () => {
    expect(crews('spike', { canStartAgent: false })).toBeUndefined();
  });

  it('finds a draft an agent made by its name, or as a draft, wherever ⌘K is, to open it on its board', () => {
    const drafts = [{ id: 'draft:a', name: 'Morning tickets', drafter: 'Captain' }];
    expect(crews('morning', { drafts })).toEqual([{ kind: 'crew', prefab: null, draft: 'draft:a' }]);
    expect(crews('morning', { drafts, canStartAgent: false })).toEqual([{ kind: 'crew', prefab: null, draft: 'draft:a' }]);
    expect(crews('draft', { drafts, canStartAgent: false })).toEqual([{ kind: 'crew', prefab: null, draft: 'draft:a' }]);
    const row = spotlightGroups('morning', { ...sources, drafts }).find((group) => group.label === CREWS_GROUP)!.rows[0]!;
    expect(row).toMatchObject({ name: 'Morning tickets', sub: 'Draft by Captain, to review' });
    expect(crews('')).toBeUndefined();
  });
});

describe('spotlightGroups and actions', () => {
  const sources = { agents: [], shells: [], zones, shows: 'turns' as const, canStartAgent: true, simplified: true };
  const actionNames = (query: string, more = {}) => names(spotlightGroups(query, { ...sources, ...more }).find((group) => group.label === 'Actions')?.rows ?? []);

  it('finds New agent and Open Settings by their name or other words', () => {
    expect(actionNames('new ag')).toEqual(['New agent']);
    expect(actionNames('preferences')).toEqual(['Open Settings']);
    // A whole run of letters, as settings need: scattered ones in "New agent" or "Open Settings" don't.
    expect(actionNames('ops')).toEqual([]);
    expect(actionNames('nw')).toEqual([]);
  });

  it('offers New agent only where one can start, lists no actions before typing, and under Classic only Park a thought', () => {
    expect(actionNames('new ag', { canStartAgent: false })).toEqual([]);
    expect(spotlightGroups('', sources).some((group) => group.label === 'Actions')).toBe(false);
    expect(actionNames('new ag', { simplified: false })).toEqual([]);
    expect(actionNames('preferences', { simplified: false })).toEqual([]);
  });

  it('finds Park a thought, under either design, by its name or other words, its key in its sub line', () => {
    for (const simplified of [true, false]) {
      expect(actionNames('park', { simplified })).toEqual(['Park a thought']);
      expect(actionNames('idea', { simplified })).toEqual(['Park a thought']);
    }
    const row = spotlightGroups('park', sources).find((group) => group.label === 'Actions')?.rows[0];
    expect(row?.sub).toMatch(/your queue · (⌘⇧P|Ctrl\+Shift\+P)$/);
  });

  it('leaves Park a thought’s key out of its sub line while the extended keys are off, as the key does nothing then', () => {
    const row = spotlightGroups('park', { ...sources, extended: false }).find((group) => group.label === 'Actions')?.rows[0];
    expect(row?.sub).toBe('A line at the back of your queue');
  });
});

describe('fuzzyMatch', () => {
  it('matches letters in order, ignoring case, and scores a whole run above scattered letters', () => {
    const run = fuzzyMatch('rev', 'Review 202');
    const scattered = fuzzyMatch('rev', 'Rename every');
    expect(run?.positions).toEqual([0, 1, 2]);
    expect(scattered?.positions).toEqual([0, 1, 8]);
    expect(run!.score).toBeGreaterThan(scattered!.score);
  });

  it('scores a match at a word’s start above one inside a word', () => {
    expect(fuzzyMatch('view', 'the view')!.score).toBeGreaterThan(fuzzyMatch('view', 'review')!.score);
  });

  it('misses letters out of order', () => {
    expect(fuzzyMatch('ver', 'Review')).toBeUndefined();
  });
});

describe('spotlightGroups and the Dock setting under Classic', () => {
  const docs = agent('Docs', { sessionId: 's-docs' });
  const api = agent('API', { sessionId: 's-api' });
  const windows = [
    { kind: 'session' as const, id: 's-api', title: 'API', placement: 'docked' as const },
    { kind: 'session' as const, id: 's-docs', title: 'Docs', placement: 'docked' as const, pinned: true },
  ];
  const sources = { agents: [docs, api], shells: [], zones, shows: 'turns' as const };

  it('lists the windows given in a Windows group once the dock leaves them out, minimised first in its sub line', () => {
    const groups = spotlightGroups('', { ...sources, windows: [windows[0]!], windowsListed: true });
    expect(groups.map((group) => group.label)).toEqual(['Windows', 'Recent', 'Zones']);
    expect(names(groups[0]!.rows)).toEqual(['API']);
    expect(groups[0]!.rows[0]!.sub.split(' · ')[0]).toBe('Minimised');
    expect(names(groups[1]!.rows)).toEqual(['Docs']);
  });

  it('finds a window the dock leaves out by typing its name', () => {
    const [group] = spotlightGroups('api', { ...sources, windows, windowsListed: true });
    expect(group!.label).toBe('Windows');
    expect(group!.rows[0]!.window).toBe('docked');
  });

  it('adds no Windows group while the dock shows everything', () => {
    expect(spotlightGroups('', { ...sources, windows }).some((group) => group.label === 'Windows')).toBe(false);
  });
});

describe('spotlightStep, the arrow keys over Needs you beside Recent', () => {
  const asking = (name: string) => agent(name, { state: 'waiting', ask: { question: 'Go?' } as Agent['ask'] });
  const groups = spotlightGroups('', {
    agents: [asking('N1'), asking('N2'), agent('R1', { createdAt: '2026-10-03T00:00:00.000Z' }), agent('R2', { createdAt: '2026-10-02T00:00:00.000Z' }), agent('R3')],
    shells: [],
    zones,
    shows: 'turns',
  });
  const key = (name: string) => `agent:s-${name}`;

  it('lays them side by side only while both are listed', () => {
    expect(sideBySide(groups)).toBe(true);
    expect(sideBySide(typed('', [agent('R1')]))).toBe(false);
    expect(sideBySide(typed('r', [asking('N1'), agent('R1')]))).toBe(false);
  });

  it('crosses to the same place in the other column with ← →, the last row of a shorter one', () => {
    expect(spotlightStep(groups, key('N2'), 'right')).toBe(key('R2'));
    expect(spotlightStep(groups, key('R3'), 'left')).toBe(key('N2'));
    expect(spotlightStep(groups, key('R1'), 'right')).toBe(key('R1'));
    expect(spotlightStep(groups, 'zone:z1', 'left')).toBe('zone:z1');
  });

  it('moves within a column with ↑ ↓, then on to the band below and round to the first row', () => {
    expect(spotlightStep(groups, key('N1'), 'down')).toBe(key('N2'));
    expect(spotlightStep(groups, key('N2'), 'down')).toBe('zone:z1');
    expect(spotlightStep(groups, key('R3'), 'down')).toBe('zone:z1');
    expect(spotlightStep(groups, 'zone:z1', 'up')).toBe(key('N2'));
    expect(spotlightStep(groups, 'zone:z2', 'down')).toBe(key('N1'));
    expect(spotlightStep(groups, key('R1'), 'up')).toBe('zone:z2');
  });

  it('walks Recent under Needs you once a narrow window stacks them, and ← → stay put', () => {
    expect(spotlightStep(groups, key('N2'), 'down', true)).toBe(key('R1'));
    expect(spotlightStep(groups, key('R1'), 'up', true)).toBe(key('N2'));
    expect(spotlightStep(groups, key('R3'), 'down', true)).toBe('zone:z1');
    expect(spotlightStep(groups, 'zone:z1', 'up', true)).toBe(key('R3'));
    expect(spotlightStep(groups, key('N2'), 'right', true)).toBe(key('N2'));
    expect(spotlightStep(groups, key('R2'), 'left', true)).toBe(key('R2'));
  });

  it('starts at the first row when none is active, and walks a single list as before', () => {
    expect(spotlightStep(groups, undefined, 'down')).toBe(key('N1'));
    const flat = typed('qx', [agent('Qx1'), agent('Qx2')]);
    expect(spotlightStep(flat, key('Qx1'), 'down')).toBe(key('Qx2'));
    expect(spotlightStep(flat, key('Qx2'), 'down')).toBe(key('Qx1'));
    expect(spotlightStep(flat, key('Qx1'), 'up')).toBe(key('Qx2'));
  });
});

describe('spotlightGroups through the boards of huddles', () => {
  const chat = agent('Huddle chat', { sessionId: 'chat', huddleChat: true, huddle: null, issue: { id: 'ENG-12', title: 'Huddles' } as Agent['issue'] });
  const builder = agent('Builder', { sessionId: 'builder', huddle: 'chat', huddleChat: false });
  const note = (id: string, data: Record<string, unknown>, more: Partial<BoardItem> = {}) => ({ id, kind: 'sticky', huddle: 'chat', zoneId: null, data, ...more }) as BoardItem;

  it('says a helper is on its huddle, where another agent says its zone', () => {
    const [found] = spotlightGroups('build', { agents: [chat, builder], shells: [], zones, shows: 'turns' });
    expect(found!.rows[0]).toMatchObject({ name: 'Builder', sub: 'ENG-12 · builder' });
  });

  it('finds the notes and documents on a huddle’s board by their words, once something is typed, saying whose board', () => {
    const huddleItems = [note('n1', { text: 'Make the dot\n8 px on dark' }), note('n2', { text: '' }), note('d1', { text: 'Huddles mock' }, { kind: 'document' })];
    const sources = { agents: [chat, builder], shells: [], zones, shows: 'turns' as const, huddleItems };
    const rows = spotlightGroups('dot', sources).flatMap((group) => group.rows);
    const item = rows.find((row) => row.subject.kind === 'item');
    expect(item).toMatchObject({ key: 'item:n1', name: 'Make the dot 8 px on dark', sub: 'Sticky note · ENG-12', subject: { kind: 'item', item: { id: 'n1' }, huddle: 'chat' } });
    expect(spotlightGroups('mock', sources).flatMap((group) => group.rows).find((row) => row.subject.kind === 'item')).toMatchObject({ sub: 'Document · ENG-12' });
    expect(spotlightGroups('', sources).flatMap((group) => group.rows).some((row) => row.subject.kind === 'item')).toBe(false);
  });

  it('finds a document an agent showed by its title, once something is typed, saying whose it is and where', () => {
    const doc = { id: 'doc-1', sessionId: 'builder', path: '/wt/findings.md', title: 'Login findings', format: 'markdown', version: 1, shownAt: '2026-10-23T10:00:00.000Z' } as Agent['docs'][number];
    const sources = { agents: [chat, { ...builder, docs: [doc] }], shells: [], zones, shows: 'turns' as const };
    const row = spotlightGroups('findings', sources).flatMap((group) => group.rows).find((each) => each.subject.kind === 'document');
    expect(row).toMatchObject({ key: 'document:doc-1', name: 'Login findings', sub: 'Document · Builder · ENG-12', subject: { kind: 'document', surface: { kind: 'document', sessionId: 'builder', documentId: 'doc-1' }, agent: { sessionId: 'builder' } } });
    expect(spotlightGroups('', sources).flatMap((group) => group.rows).some((each) => each.subject.kind === 'document')).toBe(false);
  });

  it('finds a hand-off doc an agent recorded by its file, opening it in a Doc tab of its window, and none it deleted', () => {
    const record = (path: string, deleted = false) => ({ kind: 'doc', key: path, path, from: null, recordedAt: '2026-10-23T10:00:00.000Z', deletedAt: deleted ? '2026-10-23T11:00:00.000Z' : null }) as Agent['records'][number];
    const sources = { agents: [chat, { ...builder, records: [record('/wt/review-notes.md'), record('/wt/old-notes.md', true)] }], shells: [], zones, shows: 'turns' as const };
    const found = (query: string) => spotlightGroups(query, sources).flatMap((group) => group.rows).filter((each) => each.subject.kind === 'document');
    expect(found('review-notes')).toMatchObject([{ key: 'doc:builder:/wt/review-notes.md', name: 'review-notes.md', sub: 'Hand-off doc · Builder · ENG-12', subject: { kind: 'document', surface: { kind: 'doc', sessionId: 'builder', path: '/wt/review-notes.md' } } }]);
    expect(found('old-notes')).toEqual([]);
  });

  it('leaves out an item whose huddle’s chat is no longer on the board as one', () => {
    const rows = spotlightGroups('dot', { agents: [builder], shells: [], zones, shows: 'turns', huddleItems: [note('n1', { text: 'the dot' })] }).flatMap((group) => group.rows);
    expect(rows.some((row) => row.subject.kind === 'item')).toBe(false);
  });
});

describe('spotlightGroups and links', () => {
  const link = 'https://github.com/acme/app/pull/44';

  it('offers a pasted pull request link as that pull request, and its page in a web tab', () => {
    const [group, ...others] = spotlightGroups(`  ${link}  `, { agents: [], shells: [], zones, shows: 'turns' });
    expect(others).toEqual([]);
    expect(group!.rows.map((row) => [row.key, row.subject, row.name, row.sub])).toEqual([
      ['pr:acme/app#44', { kind: 'pr', pr: { repo: 'acme/app', number: 44, url: link } }, 'acme/app#44', 'Pull request'],
      ['web:' + link, { kind: 'web', url: link }, 'Open the page instead', 'In a web tab; GitHub may ask you to sign in'],
    ]);
  });

  it('names a pasted pull request by its number and title, its repo and author below, once they are read or as an open one of the board’s', () => {
    const read = spotlightGroups(link, { agents: [], shells: [], zones, shows: 'turns', pastedPullRequest: { repo: 'acme/app', number: 44, title: 'Fix the docs', author: 'hubot' } });
    expect([read[0]!.rows[0]!.name, read[0]!.rows[0]!.sub]).toEqual(['#44 Fix the docs', 'acme/app · by hubot']);
    const listed = spotlightGroups(link, { agents: [], shells: [], zones, shows: 'turns', openPullRequests: [openPr(44, 'Fix it', { author: 'monalisa' })] });
    expect([listed[0]!.rows[0]!.name, listed[0]!.rows[0]!.sub]).toEqual(['#44 Fix it', 'acme/app · by monalisa']);
  });

  it('offers any other web link in a web tab', () => {
    const [group] = spotlightGroups('https://example.com/docs', { agents: [agent('Docs')], shells: [], zones, shows: 'turns' });
    expect(group!.rows.map((row) => [row.subject, row.name, row.sub])).toEqual([[{ kind: 'web', url: 'https://example.com/docs' }, 'example.com/docs', 'Open in a web tab']]);
  });
});

const openPr = (number: number, title: string, more: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  repo: 'acme/app',
  number,
  title,
  url: `https://github.com/${more.repo ?? 'acme/app'}/pull/${number}`,
  author: 'hubot',
  branch: `branch-${number}`,
  draft: false,
  reviewRequested: false,
  ...more,
});

describe('spotlightGroups and the open pull requests of the board’s repos', () => {
  const mine = agent('Hooks', { pullRequests: [{ ...pr(571, 'Hooks go quiet'), url: 'https://github.com/acme/app/pull/571' }] });
  const open = [
    openPr(571, 'Hooks go quiet'),
    openPr(580, 'Rotate the keys', { repo: 'acme/ops', reviewRequested: true, author: 'monalisa' }),
    openPr(575, 'Fix the docs', { draft: true }),
    openPr(9, 'Tidy up', { repo: 'acme/ops' }),
  ];
  const groups = (query: string) => spotlightGroups(query, { agents: [mine, agent('None')], shells: [], zones, shows: 'turns', openPullRequests: open });

  it('lists those whose review is asked of you, then the agents with one, then the rest by repo', () => {
    const found = groups('pr:');
    expect(found.map((group) => [group.label, names(group.rows)])).toEqual([
      ['Review requested from you', ['Rotate the keys']],
      ['On the board', ['Hooks']],
      ['Open in acme/app', ['Fix the docs']],
      ['Open in acme/ops', ['Tidy up']],
    ]);
    expect(found[0]!.rows[0]).toMatchObject({ key: 'pr:acme/ops#580', subject: { kind: 'pr', pr: { repo: 'acme/ops', number: 580, url: 'https://github.com/acme/ops/pull/580' } }, sub: 'acme/ops#580 · monalisa' });
    expect(found[2]!.rows[0]!.sub).toBe('acme/app#575 · hubot · draft');
  });

  it('narrows them all by number or title, and ranks them by the words left', () => {
    expect(groups('pr:#9').map((group) => [group.label, names(group.rows)])).toEqual([['Open in acme/ops', ['Tidy up']]]);
    expect(groups('pr: docs').map((group) => [group.label, names(group.rows)])).toEqual([['Open in acme/app', ['Fix the docs']]]);
  });

  it('keeps to the agents with another filter beside it', () => {
    expect(groups('pr: zone:agent').map((group) => [group.label, names(group.rows)])).toEqual([[undefined, ['Hooks']]]);
  });
  it("lists a pull request an agent on the board pushed to once, as its agent's row, even with its review asked of you", () => {
    const pusher = agent('Keys', { pushedPullRequests: [{ ...pr(580, 'Rotate the keys'), url: 'https://github.com/acme/ops/pull/580' }] });
    const found = spotlightGroups('pr:', { agents: [mine, pusher], shells: [], zones, shows: 'turns', openPullRequests: open });
    expect(found.map((group) => [group.label, names(group.rows)])).toEqual([
      ['On the board', ['Hooks', 'Keys']],
      ['Open in acme/app', ['Fix the docs']],
      ['Open in acme/ops', ['Tidy up']],
    ]);
  });

  it("still lists an agent's later pull requests, which its row doesn't stand for, as rows of their own", () => {
    const pusher = agent('Keys', {
      pushedPullRequests: [
        { ...pr(9, 'Tidy up'), url: 'https://github.com/acme/ops/pull/9' },
        { ...pr(580, 'Rotate the keys'), url: 'https://github.com/acme/ops/pull/580' },
      ],
    });
    const found = spotlightGroups('pr:580', { agents: [mine, pusher], shells: [], zones, shows: 'turns', openPullRequests: open });
    expect(found.map((group) => [group.label, names(group.rows)])).toEqual([['Review requested from you', ['Rotate the keys']]]);
    const all = spotlightGroups('pr:', { agents: [mine, pusher], shells: [], zones, shows: 'turns', openPullRequests: open });
    expect(all.map((group) => [group.label, names(group.rows)])).toEqual([
      ['Review requested from you', ['Rotate the keys']],
      ['On the board', ['Hooks', 'Keys']],
      ['Open in acme/app', ['Fix the docs']],
    ]);
  });
});

describe('what ⌘K says when the open pull requests could not be read', () => {
  it("says why under a pr: filter, and nothing elsewhere or once they are read", () => {
    expect(pullRequestsNote('pr: keys', 'gh: not logged in')).toBe("Couldn't read GitHub's open PRs: gh: not logged in");
    expect(pullRequestsNote('Hooks', 'gh: not logged in')).toBeUndefined();
    expect(pullRequestsNote('pr:', undefined)).toBeUndefined();
  });
});

describe('spotlightGroups across boards', () => {
  const board = (id: string, name: string, more: Partial<Board> = {}): Board => ({ id, name, color: '#0ca678', position: 0, pausedAt: null, muted: false, ...more }) as Board;
  const shown = board('b-main', 'Main', { position: 0 });
  const website = board('b-web', 'Website', { position: 1, color: '#1098ad' });
  const quiet = board('b-quiet', 'Quiet', { position: 2, muted: true });
  const allZones = [{ ...zone('z1', 'agent-board'), boardId: 'b-main' }, { ...zone('z2', 'marketing-site'), boardId: 'b-web' }, { ...zone('z3', 'docs'), boardId: 'b-quiet' }] as Zone[];
  const sources = { shells: [], zones: allZones, shows: 'turns' as const, boards: [shown, website, quiet], board: 'b-main' };
  const ranked = (query: string, agents: Agent[], more = {}) => spotlightGroups(query, { ...sources, agents, ...more }).find((group) => group.label === undefined)?.rows ?? [];

  it('reads b: as plain text where there are no boards, as in a pop-out window', () => {
    const bug = agent('b:ug triage', { zoneId: 'z1' });
    const rows = spotlightGroups('b:ug', { shells: [], zones: allZones, shows: 'turns', agents: [bug] }).find((group) => group.label === undefined)?.rows ?? [];
    expect(names(rows)).toContain('b:ug triage');
  });

  it("ranks the board shown's agents first, then other boards', a weaker match here above a better one there", () => {
    const there = agent('Site footer fix', { zoneId: 'z2' });
    const here = agent('Take the site screenshots', { zoneId: 'z1' });
    const rows = ranked('site', [there, here]);
    expect(names(rows)).toEqual(['Take the site screenshots', 'Site footer fix', 'marketing-site']);
    expect(rows[0]!.board).toBeUndefined();
    expect(rows[1]!.board).toEqual({ id: 'b-web', name: 'Website', color: '#1098ad' });
  });

  it("finds another board's zones, by their own board, with its chip, after the board shown's", () => {
    const rows = ranked('s', [], { zones: [...allZones, { ...zone('z4', 'site-here'), boardId: 'b-main' } as Zone] });
    expect(names(rows)).toEqual(['site-here', 'marketing-site', 'docs']);
    expect(rows.map((row) => row.board?.name)).toEqual([undefined, 'Website', 'Quiet']);
  });

  it("puts a loose agent on its own board, and one with no board on the board shown, and names another board's zone", () => {
    const loose = agent('Loose there', { zoneId: null, boardId: 'b-web' });
    const nowhere = agent('Loose nowhere', { zoneId: null, boardId: undefined });
    const inZone = agent('In a zone there', { zoneId: 'z2', boardId: 'b-main' });
    const rows = ranked('loose', [loose, nowhere]);
    expect(names(rows)).toEqual(['Loose nowhere', 'Loose there']);
    expect(rows[1]!.board?.id).toBe('b-web');
    // Its zone's board wins over its own.
    expect(ranked('in a zone', [inZone])[0]!.board?.id).toBe('b-web');
    expect(ranked('in a zone', [inZone])[0]!.sub).toBe('marketing-site · in-a-zone-there');
  });

  it('lists the other boards whose name matches in a Boards group, ahead of the sessions, and switches to one', () => {
    const groups = spotlightGroups('site', { ...sources, agents: [agent('Site footer fix', { zoneId: 'z2' })] });
    expect(groups.map((group) => group.label)).toEqual([BOARDS_GROUP, undefined]);
    const [row] = groups[0]!.rows;
    expect(row).toMatchObject({ name: 'Website', subject: { kind: 'board', board: website }, sub: 'Switch board' });
    expect(row!.marks).toEqual([3, 4, 5, 6]);
    // The board shown is not one to switch to.
    expect(spotlightGroups('main', { ...sources, agents: [] }).some((group) => group.label === BOARDS_GROUP)).toBe(false);
  });

  it('says how many agents need you on a board found', () => {
    const asking = agent('Asks', { zoneId: 'z2', state: 'waiting', ask: { question: 'Go?' } as Agent['ask'] });
    const [boards] = spotlightGroups('web', { ...sources, agents: [asking] });
    expect(boards!.rows[0]!.sub).toBe('1 needs you · Switch board');
  });

  it('counts no one on a paused board, as the board menu does', () => {
    const asking = agent('Asks', { zoneId: 'z2', state: 'waiting', ask: { question: 'Go?' } as Agent['ask'] });
    const paused = { ...website, pausedAt: '2026-12-02T09:00:00.000Z' };
    const [boards] = spotlightGroups('web', { ...sources, boards: [shown, paused, quiet], agents: [asking] });
    expect(boards!.rows[0]!.sub).toBe('Paused · Switch board');
  });

  it('lists only the boards under b:, the one shown too, in their order', () => {
    const [group, ...rest] = spotlightGroups('b:', { ...sources, agents: [agent('Main thing')] });
    expect(rest).toEqual([]);
    expect(group!.label).toBe(BOARDS_GROUP);
    expect(names(group!.rows)).toEqual(['Main', 'Website', 'Quiet']);
    expect(group!.rows[0]!.sub).toBe('This board');
    expect(names(spotlightGroups('b:web', { ...sources, agents: [] })[0]!.rows)).toEqual(['Website']);
    expect(names(spotlightGroups('b: qui', { ...sources, agents: [] })[0]!.rows)).toEqual(['Quiet']);
  });

  it('offers b: among the filters only with the boards', () => {
    expect(names(spotlightGroups(':', { ...sources, agents: [] })[0]!.rows)).toEqual(['zone:', 'pr:', 'issue:', 'b:']);
    expect(names(spotlightGroups(':', { agents: [], shells: [], zones, shows: 'turns' })[0]!.rows)).toEqual(['zone:', 'pr:', 'issue:']);
  });

  it("ranks the board shown's first under a filter too", () => {
    const there = agent('Fix there', { zoneId: 'z2', issue: { id: 'ABC-1', title: 'Fix' } as Agent['issue'] });
    const here = agent('Fix here', { zoneId: 'z1', issue: { id: 'ABC-2', title: 'Fix' } as Agent['issue'], createdAt: '2026-09-01T00:00:00.000Z' });
    const [group] = spotlightGroups('issue:abc', { ...sources, agents: [there, here] });
    expect(names(group!.rows)).toEqual(['Fix here', 'Fix there']);
    expect(group!.rows[1]!.board?.name).toBe('Website');
  });

  it("before typing, lists the agents that need you on every board not muted, the board shown's first, and keeps Recent and Zones to the board shown", () => {
    const waiting = { state: 'waiting', ask: { question: 'Go?' } as Agent['ask'] } as const;
    const there = agent('Waits there', { ...waiting, zoneId: 'z2' });
    const muted = agent('Waits muted', { ...waiting, zoneId: 'z3' });
    const here = agent('Waits here', { ...waiting, zoneId: 'z1' });
    const groups = spotlightGroups('', { ...sources, agents: [there, muted, here, agent('Busy there', { zoneId: 'z2' }), agent('Busy here')] });
    expect(groups.map((group) => group.label)).toEqual(['Needs you', 'Recent', 'Zones']);
    expect(names(groups[0]!.rows)).toEqual(['Waits here', 'Waits there']);
    expect(groups[0]!.rows[1]!.board?.name).toBe('Website');
    expect(names(groups[1]!.rows)).toEqual(['Busy here']);
    expect(names(groups[2]!.rows)).toEqual(['agent-board']);
  });

  it('offers New board… among the actions, under either design, only with the boards', () => {
    const actions = (more = {}) => names(spotlightGroups('new board', { ...sources, agents: [], ...more }).find((group) => group.label === 'Actions')?.rows ?? []);
    expect(actions()).toEqual(['New board…']);
    expect(actions({ simplified: true })).toEqual(['New board…']);
    expect(actions({ boards: [] })).toEqual([]);
  });

  it('offers Pause board… for the board shown while it runs, and Resume board once it is paused, under either design', () => {
    const actions = (query: string, more = {}) => spotlightGroups(query, { ...sources, agents: [], ...more }).find((group) => group.label === 'Actions')?.rows ?? [];
    for (const simplified of [true, false]) {
      expect(names(actions('pause', { simplified }))).toEqual(['Pause board…']);
      expect(names(actions('resume', { simplified }))).toEqual([]);
      const paused = { boards: [{ ...shown, pausedAt: '2026-12-01T10:00:00Z' }, website, quiet], simplified };
      expect(names(actions('resume', paused))).toEqual(['Resume board']);
      // Never both: on a paused board, "pause" finds Resume board (by "unpause").
      expect(names(actions('pause', paused))).toEqual(['Resume board']);
    }
    expect(actions('pause')[0]).toMatchObject({ key: 'action:pauseBoard', subject: { kind: 'action', action: 'pauseBoard' }, sub: 'Main: its agents rest, its clocks hold' });
    expect(actions('resume', { boards: [{ ...shown, pausedAt: '2026-12-01T10:00:00Z' }] })[0]).toMatchObject({ key: 'action:resumeBoard', sub: 'Main: wake the agents its pause rested' });
    // Found by other words too.
    expect(names(actions('hold'))).toEqual(['Pause board…']);
    expect(names(actions('wake', { boards: [{ ...shown, pausedAt: '2026-12-01T10:00:00Z' }] }))).toEqual(['Resume board']);
  });

  it('offers neither with no board shown, as in a pop-out window', () => {
    const actions = (query: string, more = {}) => names(spotlightGroups(query, { ...sources, agents: [], ...more }).find((group) => group.label === 'Actions')?.rows ?? []);
    expect(actions('pause', { board: undefined })).toEqual([]);
    expect(actions('pause', { boards: undefined })).toEqual([]);
  });

  it('offers neither on a flow board, which has no agents to pause', () => {
    const actions = (query: string, more = {}) => names(spotlightGroups(query, { ...sources, agents: [], ...more }).find((group) => group.label === 'Actions')?.rows ?? []);
    expect(actions('pause', { boards: [{ ...shown, kind: 'flow' }, website, quiet] })).toEqual([]);
    expect(actions('resume', { boards: [{ ...shown, kind: 'flow', pausedAt: '2026-12-01T10:00:00Z' }, website, quiet] })).toEqual([]);
  });

  it('takes every row as the board shown\'s with no board given', () => {
    const rows = spotlightGroups('site', { agents: [agent('Site fix', { zoneId: 'z2' })], shells: [], zones, shows: 'turns', boards: [shown, website] }).flatMap((group) => group.rows);
    expect(rows.every((row) => row.board === undefined)).toBe(true);
  });
});

describe('boardOfSubject', () => {
  const zonesOn = [{ ...zone('z1', 'a'), boardId: 'b1' }, { ...zone('z2', 'b'), boardId: 'b2' }] as Zone[];
  const on = (subject: Parameters<typeof boardOfSubject>[0], agents: Agent[] = []) => boardOfSubject(subject, { zones: zonesOn, board: 'b1', agents });

  it("puts a session on its zone's board, a loose one on its own, and one with neither on the board shown", () => {
    expect(on({ kind: 'agent', agent: agent('A', { zoneId: 'z2', boardId: 'b1' }) })).toBe('b2');
    expect(on({ kind: 'shell', shell: shell('S', { zoneId: null, boardId: 'b2' }) })).toBe('b2');
    expect(on({ kind: 'agent', agent: agent('A', { zoneId: null, boardId: undefined }) })).toBe('b1');
  });

  it("puts a document on its agent's board, an item on its huddle's, and nothing on a setting", () => {
    const chat = agent('Chat', { zoneId: 'z2' });
    expect(on({ kind: 'document', agent: chat, surface: {} as never })).toBe('b2');
    expect(on({ kind: 'item', item: {} as BoardItem, huddle: chat.sessionId }, [chat])).toBe('b2');
    expect(on({ kind: 'setting', pane: 'x' })).toBeUndefined();
    expect(boardOfSubject({ kind: 'agent', agent: chat }, { zones: zonesOn })).toBeUndefined();
  });
});
