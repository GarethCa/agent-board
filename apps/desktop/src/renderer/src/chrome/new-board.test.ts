import { describe, expect, it } from 'vitest';
import { ZONE_COLORS, type Board, type Zone } from '@agent-board/daemon/protocol';
import { afterMade, createParams, draftProblem, makeBoard, NEW_BOARD_ZONE_AT, newBoardDraft, suggestedColor, withName, withPlace, type NewBoardApi } from './new-board';

/** The palette's nth colour. */
const color = (n: number): string => ZONE_COLORS[n]!;

const board = (fields: Partial<Board> = {}): Board => ({ id: 'b2', name: 'Website', color: color(1), icon: null, defaultRepo: null, defaultFolder: null, ...fields }) as Board;

describe('suggestedColor', () => {
  it('offers the first colour no board has', () => {
    expect(suggestedColor([{ color: color(0) }, { color: color(1) }])).toBe(color(2));
  });

  it('offers the colour fewest boards have once every colour is used', () => {
    const boards = ZONE_COLORS.map((each) => ({ color: each }));
    expect(suggestedColor([...boards, { color: color(0) }])).toBe(color(1));
  });

  it('reads a colour in capitals as the same colour, and ignores one off the palette', () => {
    expect(suggestedColor([{ color: color(0).toUpperCase() }, { color: '#123456' }])).toBe(color(1));
  });
});

describe('the draft', () => {
  const start = newBoardDraft([]);

  it('starts empty and unnamed, in the suggested colour', () => {
    expect(start).toMatchObject({ kind: 'board', name: '', named: false, icon: '', place: null, start: { kind: 'empty' }, color: color(0) });
  });

  it('starts a flow board the same way, as a flow board', () => {
    expect(newBoardDraft([], 'flow')).toMatchObject({ kind: 'flow', name: '', place: null, start: { kind: 'empty' } });
  });

  it('takes its name from the repo picked until a name is typed', () => {
    const picked = withPlace(start, { path: '/code/jarvis-site', repoRoot: '/code/jarvis-site' });
    expect(picked.name).toBe('jarvis-site');
    const typed = withName(picked, 'Website');
    expect(withPlace(typed, { path: '/code/other', repoRoot: '/code/other' }).name).toBe('Website');
  });

  it('follows the repo again once the typed name is cleared, and clears with no repo', () => {
    const cleared = withName(withName(start, 'Website'), '');
    expect(withPlace(cleared, { path: '/code/recipes', repoRoot: '/code/recipes' }).name).toBe('recipes');
    expect(withPlace(withPlace(start, { path: '/code/recipes', repoRoot: '/code/recipes' }), null).name).toBe('');
  });

  it("puts the repo's name back in the field when the typed name is cleared", () => {
    const typed = withName(withPlace(start, { path: '/code/recipes', repoRoot: '/code/recipes' }), 'Cooking');
    expect(withName(typed, '')).toMatchObject({ name: 'recipes', named: false });
    expect(withName(withName(start, 'Cooking'), '')).toMatchObject({ name: '', named: false });
  });

  it('needs a name, an icon that fits, and a prefab when it starts from one', () => {
    expect(draftProblem(start)).toBe('Give the board a name.');
    expect(draftProblem(withName(start, '   '))).toBe('Give the board a name.');
    expect(draftProblem({ ...withName(start, 'Scratch'), icon: 'toolong' })).toMatch(/icon/);
    expect(draftProblem({ ...withName(start, 'Scratch'), start: { kind: 'prefab', prefab: '' } })).toMatch(/prefab/);
    expect(draftProblem(withName(start, 'Scratch'))).toBeUndefined();
  });
});

describe('createParams', () => {
  it('sends a board with no default repo or folder when none is picked', () => {
    expect(createParams({ ...newBoardDraft([]), name: ' Scratch ' })).toEqual({ name: 'Scratch', color: color(0) });
  });

  it('sends the repo and the folder in it, and the icon typed', () => {
    const draft = withPlace({ ...newBoardDraft([]), icon: ' 🌐 ' }, { path: '/code/mono/apps/web', repoRoot: '/code/mono' });
    expect(createParams(draft)).toEqual({ name: 'web', color: color(0), icon: '🌐', defaultRepo: '/code/mono', defaultFolder: 'apps/web' });
  });

  it('sends a flow board as one, with no repo or folder', () => {
    const draft = withPlace({ ...newBoardDraft([], 'flow'), name: 'Intake', named: true }, { path: '/code/x', repoRoot: '/code/x' });
    expect(createParams(draft)).toEqual({ name: 'Intake', color: color(0), kind: 'flow' });
  });
});

describe('makeBoard', () => {
  const zone = { id: 'z1', name: 'jarvis-site' } as Zone;
  const fakeApi = (added: Awaited<ReturnType<NewBoardApi['zones']['addFolder']>> | Error = { status: 'added', zone }, opens: Error | undefined = undefined) => {
    const calls: string[] = [];
    const api: NewBoardApi = {
      boards: {
        create: async (params) => {
          calls.push(`create ${params.name}`);
          return board({ name: params.name });
        },
        open: async (id) => {
          calls.push(`open ${id}`);
          if (opens !== undefined) throw opens;
          return board();
        },
      },
      zones: {
        addFolder: async (path, params) => {
          calls.push(`zone ${path} on ${params.boardId} at ${params.x},${params.y}`);
          if (added instanceof Error) throw added;
          return added;
        },
        addUnbound: async (params) => {
          calls.push(`unbound ${params.name} on ${params.boardId} at ${params.x},${params.y}`);
          return { id: 'z2', name: params.name } as Zone;
        },
      },
    };
    return { api, calls };
  };

  it('makes a board with no repo and shows it, with no zone', async () => {
    const { api, calls } = fakeApi();
    const made = await makeBoard(api, withName(newBoardDraft([]), 'Scratch'));
    expect(calls).toEqual(['create Scratch', 'open b2']);
    expect(made.zone).toBeUndefined();
  });

  it('makes the repo zone on the new board, at its centre, before showing it', async () => {
    const { api, calls } = fakeApi();
    const made = await makeBoard(api, withPlace(newBoardDraft([]), { path: '/code/jarvis-site', repoRoot: '/code/jarvis-site' }));
    expect(calls).toEqual(['create jarvis-site', `zone /code/jarvis-site on b2 at ${NEW_BOARD_ZONE_AT.x},${NEW_BOARD_ZONE_AT.y}`, 'open b2']);
    expect(made.zone).toBe(zone);
  });

  it('makes the board and shows it when its zone is refused, saying why', async () => {
    const { api, calls } = fakeApi({ status: 'rejected', message: 'not a folder any more' });
    const made = await makeBoard(api, withPlace(newBoardDraft([]), { path: '/gone', repoRoot: null }));
    expect(calls.at(-1)).toBe('open b2');
    expect(made.zoneProblem).toBe('not a folder any more');
  });

  it('says why when making the zone throws', async () => {
    const { api } = fakeApi(new Error('daemon away'));
    const made = await makeBoard(api, withPlace(newBoardDraft([]), { path: '/code/x', repoRoot: '/code/x' }));
    expect(made.zoneProblem).toBe('daemon away');
  });

  it('gives a crew prefab with no repo a zone with no folder, so its crew has somewhere to start', async () => {
    const { api, calls } = fakeApi();
    const made = await makeBoard(api, { ...withName(newBoardDraft([]), 'Triage'), start: { kind: 'prefab', prefab: 'Implementer + reviewer' } });
    expect(calls).toEqual(['create Triage', `unbound Triage on b2 at ${NEW_BOARD_ZONE_AT.x},${NEW_BOARD_ZONE_AT.y}`, 'open b2']);
    expect(made.zone).toMatchObject({ id: 'z2', name: 'Triage' });
  });

  it('makes a flow board and shows it with no zone, whatever the draft started from', async () => {
    const { api, calls } = fakeApi();
    const made = await makeBoard(api, { ...withName(newBoardDraft([], 'flow'), 'Intake'), start: { kind: 'prefab', prefab: 'Implementer + reviewer' } });
    expect(calls).toEqual(['create Intake', 'open b2']);
    expect(made.zone).toBeUndefined();
  });

  it('keeps the board made when showing it fails, saying why, so it is not made twice', async () => {
    const { api } = fakeApi(undefined, new Error('window gone'));
    const made = await makeBoard(api, withName(newBoardDraft([]), 'Scratch'));
    expect(made).toMatchObject({ board: { id: 'b2' }, openProblem: 'window gone' });
  });
});

describe('afterMade', () => {
  const made = { board: board({ id: 'b2', name: 'Site' }), zone: { id: 'z1' } as Zone };
  const prefab = { kind: 'prefab', prefab: 'Implementer + reviewer' } as const;

  it("opens the prefab's prompt box in the new zone, on the new board", () => {
    expect(afterMade(made, prefab)).toEqual({ problems: [], crew: { prefab: 'Implementer + reviewer', zone: made.zone, boardId: 'b2' } });
  });

  it('opens nothing for an empty start', () => {
    expect(afterMade(made, { kind: 'empty' })).toEqual({ problems: [] });
  });

  it("says what went wrong, and opens no prompt box on a board that isn't shown", () => {
    const after = afterMade({ ...made, zone: undefined, zoneProblem: 'refused', openProblem: 'window gone' }, prefab);
    expect(after.problems).toEqual(['Made Site, but not its first zone: refused', 'Made Site, but could not show it: window gone']);
    expect(after.crew).toBeUndefined();
  });
});
