import { describe, expect, it } from 'vitest';
import type { OrchestratorActivity } from '@agent-board/daemon/protocol';
import { DEFAULT_ACTIVITY_LIMIT } from '@agent-board/daemon/protocol';
import { activityText, mayHaveOlder, withLogged, withOlder } from './activity';

const line = (fields: Partial<OrchestratorActivity>): OrchestratorActivity => ({
  id: 1,
  at: '2026-10-13T01:12:00.000Z',
  orchestratorId: 'lead',
  orchestratorName: 'Ship M2.5',
  action: 'spawn',
  targetId: 'w1',
  targetName: 'web impl',
  detail: 'claude in web: Implement the zone switch',
  outcome: 'done',
  reason: null,
  ...fields,
});

describe('activityText', () => {
  it('says what it did to whom, or what it tried when refused', () => {
    expect(activityText(line({}))).toBe('started web impl');
    expect(activityText(line({ outcome: 'refused', reason: 'outside its zone' }))).toBe('tried to start web impl');
  });

  it('puts what goes before the name and after it around the name', () => {
    expect(activityText(line({ action: 'add-zone', targetName: 'Review' }))).toBe('made the zone Review');
    expect(activityText(line({ action: 'continue' }))).toBe('continued web impl on credits');
    expect(activityText(line({ action: 'continue', outcome: 'refused' }))).toBe('tried to continue web impl on credits');
    expect(activityText(line({ action: 'crew-go-on-without', targetName: 'Build' }))).toBe('let the crew Build go on without what was missing');
  });

  it('names no one when there was no one, by what the action acts on', () => {
    expect(activityText(line({ outcome: 'refused', targetId: null, targetName: null }))).toBe('tried to start an agent');
    expect(activityText(line({ action: 'move', outcome: 'refused', targetName: null }))).toBe('tried to move a tile');
    expect(activityText(line({ action: 'crew-go-on', outcome: 'refused', targetName: null }))).toBe('tried to let a crew go on');
  });
});

describe('withLogged', () => {
  it("puts the orchestrator's new line first, once, and leaves out other orchestrators'", () => {
    const listed = [line({ id: 2 }), line({ id: 1 })];
    expect(withLogged(listed, 'lead', line({ id: 3 })).map((entry) => entry.id)).toEqual([3, 2, 1]);
    expect(withLogged(listed, 'lead', line({ id: 2 }))).toBe(listed);
    expect(withLogged(listed, 'lead', line({ id: 4, orchestratorId: 'other' }))).toBe(listed);
  });
});

describe('withOlder', () => {
  it('adds a page of older lines after those read, each once, and says a full page may have more', () => {
    const read = [line({ id: 5 }), line({ id: 4 })];
    expect(withOlder(read, [line({ id: 4 }), line({ id: 3 })]).map((entry) => entry.id)).toEqual([5, 4, 3]);
    expect(mayHaveOlder(DEFAULT_ACTIVITY_LIMIT)).toBe(true);
    expect(mayHaveOlder(DEFAULT_ACTIVITY_LIMIT - 1)).toBe(false);
  });
});
