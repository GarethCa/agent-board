import { describe, expect, it } from 'vitest';
import { DEFAULT_SETUP } from './AgentSetup';
import { agentText, branchText, checkoutText, crewNamePlaceholder, launchCount, namePlaceholder, reviewNote, reviewsText } from './new-agent-text';

describe('the New agent pop-up’s Name box', () => {
  const issue = { provider: 'linear' as const, id: 'ABC-41', title: 'Interval timer' };

  it('says what names the agent when it is left empty', () => {
    expect(namePlaceholder({ kind: 'huddle', role: null, issue: undefined })).toBe("Optional name. If empty, the task's first line");
    expect(namePlaceholder({ kind: 'plain', role: 'reviewer', issue: undefined })).toBe("Optional name. If empty, the task's first line");
    expect(namePlaceholder({ kind: 'huddle', role: 'implementer', issue: undefined })).toBe('Optional name. If empty, a number like huddle-2');
    expect(namePlaceholder({ kind: 'huddle', role: 'implementer', issue })).toBe('Optional name. If empty, ABC-41 and its title');
  });
});

describe('a crew’s Name box', () => {
  it('says what names its first agent when it is left empty: the prefab, its ticket, its brief, or the prompt', () => {
    expect(crewNamePlaceholder({ name: 'builder', brief: 'Builds it' }, 'ABC-12')).toBe('Optional name. If empty, builder');
    expect(crewNamePlaceholder({ name: null }, 'ABC-12')).toBe('Optional name. If empty, its ticket');
    expect(crewNamePlaceholder({ name: null, brief: 'Builds it' }, '')).toBe("Optional name. If empty, its brief's first line");
    expect(crewNamePlaceholder({ name: null }, ' ')).toBe("Optional name. If empty, the prompt's first line");
    expect(crewNamePlaceholder(undefined, '')).toBe("Optional name. If empty, the prompt's first line");
  });
});

describe('what the New agent pop-up’s chips read', () => {
  it('names the agent, and its model once one is picked', () => {
    expect(agentText(DEFAULT_SETUP)).toBe('Claude');
    expect(agentText({ ...DEFAULT_SETUP, model: 'opus' })).toBe('Claude · Opus');
    expect(agentText({ ...DEFAULT_SETUP, harness: 'codex', model: 'gpt-5-codex' })).toBe('Codex · gpt-5-codex');
  });

  it('says where the new branch comes from, and its name once typed', () => {
    expect(branchText('', '')).toEqual({ text: 'New branch from HEAD', short: 'From HEAD', code: false });
    expect(branchText(' main ', ' my-branch ')).toEqual({ text: 'main → my-branch', code: true });
    expect(branchText('', 'my-branch')).toEqual({ text: 'HEAD → my-branch', code: true });
    expect(branchText('main', '')).toEqual({ text: 'New branch from main', short: 'From main', code: false });
  });

  it('says whose branch a reviewer reviews, or which of the repo’s own', () => {
    const agent = { name: 'Interval timer', branch: 'abc-41-interval-timer' };
    expect(reviewsText(agent, '')).toEqual({ text: 'Reviews Interval timer · abc-41-interval-timer', code: false });
    expect(reviewsText(undefined, ' main ')).toEqual({ text: 'Reviews main', code: false });
    expect(reviewsText(undefined, '')).toEqual({ text: "Reviews the repo's checked-out branch", code: false });
  });

  it('says which repo a review starts in, when it isn’t the one the pop-up shows', () => {
    const agent = { repoRoot: '/r/api' };
    expect(reviewNote(agent, '/r/storefront')).toBe("Starts in api, the reviewed agent's own repo, on a detached checkout of that branch in a worktree of its own.");
    expect(reviewNote(agent, '/r/api')).toBe('It starts on a detached checkout of that branch, in a worktree of its own.');
    expect(reviewNote(undefined, '/r/storefront')).toBe('It starts on a detached checkout of that branch, in a worktree of its own.');
  });

  it('says where an orchestrator works, with the branches typed for a new worktree', () => {
    expect(checkoutText('main', undefined)).toEqual({ text: 'In the main checkout', code: false });
    expect(checkoutText('worktree', undefined)).toEqual({ text: 'In a new worktree', code: false });
    expect(checkoutText('worktree', { base: ' ', branch: '' })).toEqual({ text: 'In a new worktree', code: false });
    expect(checkoutText('worktree', { base: 'main', branch: '' })).toEqual({ text: 'In a new worktree from main', short: 'Worktree from main', code: false });
    expect(checkoutText('worktree', { base: 'main', branch: 'my-branch' })).toEqual({ text: 'main → my-branch', code: true });
    // Typed, then back to the main checkout: they don't apply.
    expect(checkoutText('main', { base: 'main', branch: 'my-branch' })).toEqual({ text: 'In the main checkout', code: false });
  });

  it('counts the launch settings, a line that can’t be read too', () => {
    expect(launchCount('')).toBe(0);
    expect(launchCount('# a note\n\nA=1\n  B=2')).toBe(2);
    expect(launchCount('A=1\nA=2')).toBe(1);
    expect(launchCount('A=1\nnonsense')).toBe(2);
  });
});
