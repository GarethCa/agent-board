import { describe, expect, it } from 'vitest';
import { FIXED_MODELS, type Agent, type HarnessModels } from '@agent-board/daemon/protocol';
import { agentSetupLine, effortChoices, effortHint, effortText, modelChoices, onHarness, onModel, plainWhereLine, shelvesSetupLine, typedRoleText, typedSoFar, userNamedRole, type AgentSetup } from './AgentSetup';

const setup = (fields: Partial<Agent> = {}) =>
  ({ harness: 'claude', model: null, effort: null, effortPending: null, role: null, roleName: null, reviews: null, ...fields }) as Agent;

describe("an agent's setup line", () => {
  it('names its reasoning effort after its model, and leaves it out for its harness’s own', () => {
    expect(agentSetupLine(setup({ model: 'opus', effort: 'high', role: 'reviewer' }))).toBe('Claude · Opus · High reasoning · Reviewer');
    expect(agentSetupLine(setup({ harness: 'codex' }))).toBe('Codex · default model · no role');
  });

  it('says when a new effort is still to be taken', () => {
    expect(effortText(setup({ effort: 'xhigh', effortPending: 'after-turn' }))).toBe('Extra high reasoning after this turn');
    expect(effortText(setup({ harness: 'codex', effort: 'low', effortPending: 'restart' }))).toBe('Low reasoning on restart');
    expect(effortText(setup())).toBeNull();
    expect(effortText(setup({ effortPending: 'restart' }))).toBe('Default reasoning on restart');
  });
});

describe('picking a new agent’s harness and model', () => {
  const models: HarnessModels = {
    ...FIXED_MODELS,
    codex: { models: [{ name: 'gpt-deep', efforts: ['low', 'high', 'ultra'] }, { name: 'gpt-quick', efforts: ['low', 'high'] }], efforts: ['low', 'high'] },
  };
  const picked = { harness: 'codex', model: 'gpt-deep', effort: 'ultra', role: 'reviewer' } as const;

  it('keeps a reasoning level the model takes', () => {
    expect(onModel(models, { ...picked, effort: 'high' }, 'codex', 'gpt-quick')).toEqual({ harness: 'codex', model: 'gpt-quick', effort: 'high', role: 'reviewer' });
    expect(onModel(models, picked, 'codex', 'gpt-deep').effort).toBe('ultra');
  });

  it('goes back to the default level for one the model doesn’t take', () => {
    expect(onModel(models, picked, 'codex', 'gpt-quick').effort).toBe('');
    expect(onModel(models, picked, 'codex', '').effort).toBe('');
    expect(onModel(models, picked, 'codex', 'gpt-typed').effort).toBe('');
    expect(onModel(models, picked, 'claude', '').effort).toBe('');
  });

  it('says what the outer levels cost, the highest offered the most', () => {
    expect(effortHint('low', ['low', 'high'])).toBe('Fastest, least usage');
    expect(effortHint('max', ['low', 'max'])).toBe('Slowest, most usage');
    expect(effortHint('max', ['low', 'max', 'ultra'])).toBeUndefined();
    expect(effortHint('ultra', ['low', 'max', 'ultra'])).toBe('Slowest, most usage');
  });

  const rows = (entries: ReturnType<typeof modelChoices>) => entries.filter((entry) => typeof entry === 'object' && 'onSelect' in entry);
  const labels = (entries: ReturnType<typeof modelChoices>) => rows(entries).map((row) => row.label);

  it('picks the harness with the model, from the models offered, and drops a level that model doesn’t take', () => {
    const kept: AgentSetup[] = [];
    const entries = modelChoices(models, 'codex', { ...picked, harness: 'claude', model: 'opus', effort: 'max' }, (next) => kept.push(next), () => undefined);
    expect(labels(entries)).toEqual(['Default', 'gpt-deep', 'gpt-quick', 'Other…']);
    rows(entries)[1]!.onSelect!();
    expect(kept).toEqual([{ harness: 'codex', model: 'gpt-deep', effort: '', role: 'reviewer' }]);
  });

  it('shows a typed model under Other, which starts from it', () => {
    const typed = { ...picked, model: 'gpt-typed' };
    expect(labels(modelChoices(models, 'codex', typed, () => undefined, () => undefined))).toEqual(['Default', 'gpt-deep', 'gpt-quick', 'Other: gpt-typed']);
    expect(typedSoFar(models, typed)).toBe('gpt-typed');
    expect(typedSoFar(models, picked)).toBe('');
  });

  it('offers the levels the model takes', () => {
    expect(labels(effortChoices(models, picked, () => undefined))).toEqual(['Default', 'Low', 'High', 'Ultra']);
    expect(labels(effortChoices(models, { ...picked, model: 'gpt-typed' }, () => undefined))).toEqual(['Default', 'Low', 'High']);
  });

  it('goes back to the default model on another harness, and stays as it is on its own', () => {
    expect(onHarness(models, { ...picked, effort: 'high' }, 'claude')).toEqual({ harness: 'claude', model: '', effort: 'high', role: 'reviewer' });
    expect(onHarness(models, picked, 'codex')).toEqual(picked);
  });
});

describe('a role on its chip', () => {
  it("reads as its menu has it for the app's own, and as named for the user's", () => {
    expect(typedRoleText('orchestrator')).toBe('Orchestrator');
    expect(typedRoleText('reviewer')).toBe('Reviewer');
    expect(typedRoleText('ledger checker')).toBe('ledger checker');
    expect(typedRoleText(null)).toBe('No role');
  });

  it('tells a role the user named from the app’s own', () => {
    for (const own of [null, 'implementer', 'reviewer', 'follow-up-reviewer', 'custom', 'orchestrator']) expect([own, userNamedRole(own)]).toEqual([own, false]);
    expect(userNamedRole('ledger checker')).toBe(true);
  });
});

describe("an agent's setup line on its shelves", () => {
  it('leaves out what is not there: a default model, no role', () => {
    expect(shelvesSetupLine(setup())).toBe('Claude');
    expect(shelvesSetupLine(setup({ model: 'opus' }))).toBe('Claude · Opus');
    expect(shelvesSetupLine(setup({ model: 'opus', effort: 'high', role: 'reviewer' }))).toBe('Claude · Opus · High reasoning · Reviewer');
  });
});

describe('the footer’s plain line', () => {
  const where = (fields: Partial<Agent> = {}) => plainWhereLine(setup({ plainFolder: false, ownsWorktree: true, worktree: '/w/a', repoRoot: '/r', ...fields }));

  it('says a copy of its own for an agent with a worktree', () => {
    expect(where()).toBe('Working in its own copy');
  });

  it('says the user’s checkout for an agent in the repo’s own folder', () => {
    expect(where({ ownsWorktree: false, worktree: '/r' })).toBe('Working in your checkout');
  });

  it('says the user’s folder for an agent in a plain folder', () => {
    expect(where({ plainFolder: true, ownsWorktree: false, worktree: '/r' })).toBe('Working in your folder');
  });

  it('names the branch a reviewer reviews', () => {
    expect(where({ reviews: { branch: 'docs/intro', head: 'abc1234' } as Agent['reviews'] })).toBe('Reviewing docs/intro’s changes');
  });
});
