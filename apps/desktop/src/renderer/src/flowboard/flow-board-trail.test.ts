import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeTrailStep } from '@agent-board/daemon/protocol';
import { lineKey, stepKey } from './flow-board-paths';
import { closesTrail, replayChoices, replayLine, replayOn, trailRows, trailRule, trailSteps, trailText, trailKeys, trailViewport } from './flow-board-trail';

const at = (seconds: number, millis = 0) => new Date(2026, 0, 5, 9, 12, seconds, millis).toISOString();
const step = (seq: number, over: Partial<IntakeTrailStep>): IntakeTrailStep => ({ seq, nodeId: 'n', name: 'Step', kind: 'rule', answer: null, reason: '', at: at(3), ms: 1, cost: null, ...over });

const STEPS = [
  step(1, { nodeId: 'in', name: 'Linear', kind: 'source', reason: 'came in from Linear', at: at(3) }),
  step(2, { nodeId: 'check', name: 'Safe?', answer: 'no', reason: 'built-in check', at: at(3, 2) }),
  step(3, { nodeId: 'ask', name: 'Clear?', kind: 'quickAgent', answer: 'yes', reason: 'one component', at: at(6, 102), cost: 0.004 }),
  step(4, { nodeId: 'slots', name: 'All agents', kind: 'limit', reason: 'waited 6 min', at: at(6 * 60 + 6, 102) }),
  step(5, { nodeId: 'go', name: 'Huddle per item', kind: 'outcome', answer: 'huddle', reason: 'started a huddle', at: at(6 * 60 + 6, 110) }),
];
const LINES = [
  { id: 'a', from: 'in', to: 'check', answer: null },
  { id: 'b', from: 'check', to: 'ask', answer: 'no' },
  { id: 'c', from: 'check', to: 'go', answer: 'yes' },
  { id: 'd', from: 'ask', to: 'slots', answer: 'yes' },
  { id: 'e', from: 'slots', to: 'go', answer: null },
];

describe('the path an item took', () => {
  it('has each step it passed and each line it left a step by', () => {
    expect(trailKeys('f', STEPS, LINES)).toEqual({
      steps: ['in', 'check', 'ask', 'slots', 'go'].map((id) => stepKey('f', id)),
      lines: [lineKey('f', 'in', null), lineKey('f', 'check', 'no'), lineKey('f', 'ask', 'yes'), lineKey('f', 'slots', null)],
    });
  });

  it('leaves out a hold the flow made at no step, and a line the flow no longer has', () => {
    const steps = [step(1, { nodeId: 'ask', answer: 'maybe' }), step(2, { nodeId: '', kind: 'outcome', answer: 'hold' })];
    expect(trailKeys('f', steps, LINES)).toEqual({ steps: [stepKey('f', 'ask')], lines: [] });
  });

  it('follows the way the user let a held item go', () => {
    const steps = [step(1, { nodeId: 'check', kind: 'user', answer: 'yes' })];
    expect(trailKeys('f', steps, LINES).lines).toEqual([lineKey('f', 'check', 'yes')]);
  });

  it('is drawn at full strength in its lane colour, a step by its own token and a line by its own', () => {
    const css = trailRule({ steps: [stepKey('f', 'in')], lines: [lineKey('f', 'in', null)] }, 'a');
    expect(css).toContain(`[data-path-key="${stepKey('f', 'in')}"]`);
    expect(css).toContain(`[data-path~="${lineKey('f', 'in', null)}"]`);
    expect(css).toContain('.flow-board:has(> [data-trail="a"]) [data-path] { opacity: 0.3; }');
    expect(css).toContain('stroke: var(--lane-color)');
    expect(trailRule({ steps: [], lines: [] }, 'a')).toBe('');
  });

  it('leaves a second board alone: every rule is held to the board with this trail on it', () => {
    const css = trailRule({ steps: [stepKey('f', 'in')], lines: [lineKey('f', 'in', null)] }, 'a');
    const selectors = css.split('}').flatMap((rule) => (rule.includes('{') ? [rule.split('{')[0]!.trim()] : []));
    expect(selectors.length).toBeGreaterThan(3);
    for (const selector of selectors) expect(selector.startsWith('.flow-board:has(> [data-trail="a"]) ')).toBe(true);
  });
});

describe('the steps as the sheet lists them', () => {
  const rows = trailRows(STEPS);

  it('says each answer and why', () => {
    expect(rows.map((row) => [row.title, row.line])).toEqual([
      ['Linear', 'Came in from Linear'],
      ['Safe?', 'no · built-in check'],
      ['Clear?', 'yes · one component'],
      ['All agents', 'Waited 6 min'],
      ['Huddle per item', 'Started a huddle'],
    ]);
  });

  it('gives the first time as the clock has it, then how long after the step before, with the cost', () => {
    expect(rows.map((row) => row.time)).toEqual(['09:12:03', '+2 ms', '+3.1 s · 0.4¢', '+6 min', '+8 ms']);
  });

  it('gives the clock time after a gap of an hour or more', () => {
    expect(trailRows([step(1, { at: at(3) }), step(2, { at: at(2 * 3600 + 3) })])[1]!.time).toBe('11:12:03');
  });

  it('copies as plain text, one line a step', () => {
    expect(trailText({ title: 'Fix drag snap', from: 'Linear' }, STEPS).split('\n')).toEqual([
      'Fix drag snap (from Linear)',
      '1. 09:12:03  Linear: Came in from Linear',
      '2. +2 ms  Safe?: no · built-in check',
      '3. +3.1 s · 0.4¢  Clear?: yes · one component',
      '4. +6 min  All agents: Waited 6 min',
      '5. +8 ms  Huddle per item: Started a huddle',
    ]);
  });
});

describe('which rows count as failed', () => {
  it('is a step that decides and gave no answer, and no other', () => {
    const kinds = ['source', 'rule', 'function', 'router', 'quickAgent', 'limit', 'outcome', 'user'] as const;
    const failed = (answer: string | null) => trailRows(kinds.map((kind, index) => step(index + 1, { kind, answer }))).filter((row) => row.failed).map((row) => row.kind);
    expect(failed(null)).toEqual(['rule', 'function', 'router', 'quickAgent']);
    expect(failed('yes')).toEqual([]);
  });
});

describe('what a replay on a draft found', () => {
  const run = { flowId: 'd', version: 1, item: { title: 'x', from: 'y', sourceId: 's' }, steps: [] };

  it('says where the item would end, or why it would wait for your approval', () => {
    expect(replayLine('Triage v2', { ...run, end: { kind: 'outcome', nodeId: 'go', name: 'Huddle per item', outcome: 'huddle' } })).toBe('On Triage v2 it would end at Huddle per item.');
    expect(replayLine('Triage v2', { ...run, end: { kind: 'hold', reason: 'no line for “maybe”' } })).toBe('On Triage v2 it would wait for your approval: no line for “maybe”.');
  });
});

describe('a replay on a draft', () => {
  it('runs the item through that draft and says what it found', async () => {
    const asked: string[][] = [];
    const testFire = async (flowId: string, itemId: string) => {
      asked.push([flowId, itemId]);
      return { flowId, version: 1, item: { title: 'x', from: 'y', sourceId: 's' }, steps: [], end: { kind: 'hold' as const, reason: 'no line' } };
    };
    await expect(replayOn(testFire, { id: 'd', name: 'v2' }, 'i')).resolves.toBe('On v2 it would wait for your approval: no line.');
    expect(asked).toEqual([['d', 'i']]);
  });
});

describe('what a replay costs', () => {
  const dry = (cost: number | null) => ({ nodeId: 'ask', name: 'Clear?', kind: 'quickAgent' as const, answer: 'yes', reason: '', ms: 1, cost });
  const run = { flowId: 'd', version: 1, item: { title: 'x', from: 'y', sourceId: 's' }, end: { kind: 'outcome' as const, nodeId: 'go', name: 'Start', outcome: 'huddle' as const } };

  it('is said with what the replay found', () => {
    expect(replayLine('v2', { ...run, steps: [dry(0.004), dry(null), dry(0.002)] })).toBe('On v2 it would end at Start. The replay cost 0.6¢.');
  });

  it('is warned of before the press, on each draft that asks a quick agent', () => {
    const draft = (name: string, kind: string) => ({ id: `id-${name}`, name, graph: { sources: [], nodes: [{ kind }] } as unknown as IntakeFlow['graph'] });
    const picked: string[] = [];
    const choices = replayChoices([draft('asks', 'quickAgent'), draft('free', 'rule')], ({ name }) => picked.push(name));
    expect(choices.map(({ label, hint }) => [label, hint])).toEqual([
      ['asks', 'Asks a quick agent, which costs money'],
      ['free', undefined],
    ]);
    expect(choices.map(({ id }) => id)).toEqual(['id-asks', 'id-free']);
    choices[1]!.onSelect();
    expect(picked).toEqual(['free']);
  });
});

describe('Esc and the trail', () => {
  const esc = { key: 'Escape', defaultPrevented: false };
  const free = { typing: false, overlay: false, onTop: true };

  it('closes it from anywhere on the board, the chip that was pressed included', () => {
    expect(closesTrail(esc, free)).toBe(true);
  });

  it('is left to a field, a menu, a sheet opened after it or whoever took it first', () => {
    for (const taken of ['typing', 'overlay'] as const) expect(closesTrail(esc, { ...free, [taken]: true })).toBe(false);
    expect(closesTrail(esc, { ...free, onTop: false })).toBe(false);
    expect(closesTrail({ ...esc, defaultPrevented: true }, free)).toBe(false);
    expect(closesTrail({ ...esc, key: 'Enter' }, free)).toBe(false);
  });
});

describe('the steps the board brings into view', () => {
  const lines = [
    { from: 'ask', to: 'ok', answer: 'yes' },
    { from: 'ask', to: 'drop', answer: 'no' },
  ];

  it('are those passed and where the lines taken lead, so where the item waits is one', () => {
    expect(trailSteps([step(1, { nodeId: 'ask', answer: 'yes' }), step(2, { nodeId: '' })], lines)).toEqual(['ask', 'ok']);
  });
});

describe('the view as a trail opens', () => {
  const pane = { width: 1000, height: 600 };
  // The panel takes the right 400.
  const room = { top: 50, bottom: 50, left: 20, right: 400 };
  const box = (x: number, width = 100) => ({ x, y: 100, width, height: 100 });
  const view = (rects: ReturnType<typeof box>[], zoom = 1) => trailViewport(rects, { x: 0, y: 0, zoom }, pane, room, 0.2);

  it('stays put when the way is already clear of the panel', () => {
    expect(view([box(100), box(400)])).toBeNull();
  });

  it('pans a way under the panel into what is left, without zooming', () => {
    expect(view([box(600), box(800)])).toEqual({ x: -440, y: 150, zoom: 1 });
  });

  it('zooms out for a way too wide, and never in', () => {
    expect(view([box(0), box(1060)])!.zoom).toBe(0.5);
    expect(view([box(1300)], 0.5)!.zoom).toBe(0.5);
  });

  it('shows the end of a way too long for the smallest zoom', () => {
    const shown = view([box(0, 5800)])!;
    expect(shown.zoom).toBe(0.2);
    expect(shown.x + 5800 * shown.zoom).toBe(600);
  });

  it('stays put with no steps, or no room beside the panel', () => {
    expect(view([])).toBeNull();
    expect(trailViewport([box(0)], { x: 0, y: 0, zoom: 1 }, { width: 400, height: 600 }, room, 0.2)).toBeNull();
  });
});

describe('a hold stored under its old name', () => {
  it('is read by its name now, in the trail and in a replay', () => {
    expect(trailRows([step(1, { nodeId: 'ok', name: 'Your OK', kind: 'outcome', answer: 'hold' })])[0]!.title).toBe('Your approval');
    expect(replayLine('v2', { flowId: 'd', version: 1, item: { title: 'x', from: 'y', sourceId: 's' }, steps: [], end: { kind: 'outcome', nodeId: 'ok', name: 'Your OK', outcome: 'hold' } })).toBe('On v2 it would end at Your approval.');
  });
});
