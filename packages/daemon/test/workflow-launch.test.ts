import { describe, expect, test } from 'vitest';
import { plannedPhases } from '../src/workflow-launch.ts';

describe('the phases a workflow script plans', () => {
  test.each([
    ['single quotes', "export const meta = { name: 'x', phases: [{ title: 'Read' }, { title: 'Write' }] };", ['Read', 'Write']],
    ['double quotes and quoted keys', 'export const meta = {"phases": [{"detail": "d", "title": "Read \\"it\\""}]}', ['Read "it"']],
    ['a template with nothing put in', 'export const meta = { phases: [{ title: `Read` }] }', ['Read']],
    ['comments', "// first\nexport const meta = { /* phases: [{ title: 'No' }] */ phases: [\n// one: it's\n{ title: 'Read' }] }", ['Read']],
    ['words inside other strings', "export const meta = { description: \"phases: [{ title: 'No' }]\", phases: [{ detail: \"title: 'No'\", title: 'Read' }] }", ['Read']],
    ['a title deeper than a phase', "export const meta = { phases: [{ title: 'Read', more: { title: 'No' } }] }", ['Read']],
    ['the same phase twice', "export const meta = { phases: [{ title: 'Read' }, { title: 'Read' }] }", ['Read']],
    ['phases of something else', "export const meta = { other: { phases: [{ title: 'No' }] } }; const phases = [{ title: 'No' }];", []],
    ['a title worked out as it runs', "export const meta = { phases: [{ title: `Read ${name}` }, { title: name }, { title: 'Check' }] }", ['Check']],
    ['no meta', "phase('Read')", []],
    ['a script cut short', "export const meta = { phases: [{ title: 'Read' }, { title: 'Wri", ['Read']],
    ['a script cut short in a comment', "export const meta = { phases: [{ title: 'Read' }, /* then { title: 'No' }", ['Read']],
  ])('%s', (_, script, phases) => {
    expect(plannedPhases({ script })).toEqual(phases);
  });

  test('at most 30, each one short plain line', () => {
    const many = Array.from({ length: 500 }, (_, i) => `{ title: 'Phase\\n${i}${'x'.repeat(400)}' }`).join(',');
    const phases = plannedPhases({ script: `export const meta = { phases: [${many}] }` });
    expect(phases).toHaveLength(30);
    expect(phases[0]).toMatch(/^Phase 0x+$/);
    expect(phases[0]!.length).toBeLessThanOrEqual(200);
  });

  test('none from a call that gives no script', () => {
    for (const input of [{ scriptPath: '/x.js' }, { script: 4 }, 'text', null, undefined]) expect(plannedPhases(input)).toEqual([]);
  });

  test('a long odd script takes no time', () => {
    const started = performance.now();
    plannedPhases({ script: `export const meta = {${"'\\".repeat(500_000)}` });
    plannedPhases({ script: 'export const meta '.repeat(50_000) });
    // Comments that never close, read several times over: one read of a script is cut short, so even a slow one is quick.
    for (let i = 0; i < 20; i++) plannedPhases({ script: `export const meta = {${'/* '.repeat(21_000)}` });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
