import { describe, expect, it } from 'vitest';
import { clockTime } from './items/agent-note';
import type { Agent } from '@agent-board/daemon/protocol';
import { calmFace, calmShellFace, shellPanesLine, technicalLine, huddleCalmFace } from './calm-tile';
import type { HuddleAsk } from './huddle';
import { galleryAgent, SHELL } from './TileGallery';

const AT = '2026-10-22T12:00:00.000Z';

/** A plain agent at work, with nothing to say: the base each case changes. */
const working = (more: Partial<Agent> = {}): Agent => ({ ...galleryAgent('running'), subagents: [], pullRequests: [], ...more });

describe('calmFace', () => {
  it('says what a working agent is doing from its own status line, with no button', () => {
    const face = calmFace(working({ status: { summary: 'Running checks', progress: 66, updatedAt: AT, setBy: null } }), 'explicit');
    expect(face).toEqual({ status: 'working', line: 'Running checks · 66%', action: null });
  });

  it('leaves the line out when there is nothing to say, never repeating the name or the task', () => {
    expect(calmFace(working(), 'explicit')).toEqual({ status: 'working', line: null, action: null });
  });

  it('asks for permission in the tool’s own words, with one filled Review & allow', () => {
    const agent = working({
      state: 'needs-permission',
      permissions: [{ id: 'p', toolName: 'Bash', toolInput: { command: 'rm -rf dist' }, subagent: null, requestedAt: AT, heldUntil: null, asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null }],
    });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', line: 'Bash: rm -rf dist', action: { kind: 'open', label: 'Review & allow', prominent: true } });
  });

  it('shows the question it asks, with a filled Answer', () => {
    const agent = working({ state: 'waiting', ask: { id: 'q', question: 'Postgres or SQLite?', options: ['Postgres', 'SQLite'], freeText: true, askedAt: AT, expiresAt: AT, onBoard: false, questions: [{ question: 'Postgres or SQLite?', options: ['Postgres', 'SQLite'], freeText: true }], answers: [null], card: null } });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', line: 'Postgres or SQLite?', action: { kind: 'open', label: 'Answer', prominent: true } });
  });

  it("shows Claude's question tool's questions, with a filled Answer rather than an allow", () => {
    const agent = working({ state: 'waiting', permissions: [{ id: 'q', toolName: 'AskUserQuestion', toolInput: {}, subagent: null, requestedAt: AT, heldUntil: null, asksInTerminal: true, sessionGrant: null, dialog: null, plan: null, questions: [{ question: 'Which cache?', header: 'Cache', options: [{ label: 'Redis', description: '' }, { label: 'In memory', description: '' }], multiSelect: false }] }] });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', line: 'Which cache? (Redis · In memory)', action: { kind: 'open', label: 'Answer', prominent: true } });
  });

  it('shows the permission, not the questions, when a subagent asks one beside its question tool', () => {
    const questions = { id: 'q', toolName: 'AskUserQuestion', toolInput: {}, subagent: null, requestedAt: AT, heldUntil: null, asksInTerminal: true, sessionGrant: null, dialog: null, plan: null, questions: [{ question: 'Which cache?', header: '', options: [], multiSelect: false }] };
    const bash = { id: 'p', toolName: 'Bash', toolInput: { command: 'rm -rf dist' }, subagent: { id: 'a1', type: 'general-purpose' }, requestedAt: AT, heldUntil: null, asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null };
    const agent = working({ state: 'needs-permission', permissions: [questions, bash] });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', line: 'Bash: rm -rf dist', action: { kind: 'open', label: 'Review & allow', prominent: true } });
  });

  it('points at a plan waiting for a decision, with a filled Read the plan', () => {
    const agent = working({ state: 'waiting', plan: { title: 'Selection strategy', decision: null } as Agent['plan'] });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', line: 'Plan to review: Selection strategy', action: { kind: 'plan', label: 'Read the plan', prominent: true } });
  });

  it('calls an agent that exited on an error Exited, with how it ended on its line and a plain Wake', () => {
    for (const exitCode of [1, 0]) {
      const face = calmFace(working({ state: 'failed', endedAt: AT, exitCode, notice: null, schedule: null }), 'explicit');
      expect(face).toMatchObject({ word: 'Exited', action: { kind: 'wake', label: 'Wake', prominent: false } });
      expect(face.line).toMatch(/^Error/);
    }
  });

  it("reads an agent a restart stopped as asleep, not Needs you: the word Stopped, and Wake as plain as a paused one's", () => {
    const stopped = calmFace(working({ state: 'stopped-by-restart', endedAt: AT }), 'explicit');
    expect(stopped).toEqual({
      status: 'paused',
      word: 'Stopped',
      line: 'Stopped when the app restarted',
      action: { kind: 'wake', label: 'Wake', prominent: false },
    });
    expect(stopped.action).toEqual(calmFace(working({ state: 'hibernated' }), 'explicit').action);
  });

  it('offers its open pull request for review once it has finished', () => {
    const agent = working({ state: 'idle', pullRequests: [{ number: 41, title: 'Add the dock', url: '', state: 'open', checks: 'passing' }] });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', word: 'To review', line: 'Changes ready to review', action: { kind: 'pull-request', label: 'Review changes', prominent: true } });
  });

  it('shows a flag’s reason and opens the agent', () => {
    const agent = working({ state: 'idle', flag: { id: 1, to: 'user', reason: 'Which port?', at: AT, via: null } });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'needs-you', line: 'Which port?', action: { kind: 'open', label: 'Open', prominent: true } });
  });

  it('gives a finished turn the user watches for an Open, with its status line as the line', () => {
    const agent = working({ state: 'waiting', status: { summary: 'Synced 214 books', progress: null, updatedAt: AT, setBy: null } });
    expect(calmFace(agent, 'turns')).toEqual({ status: 'needs-you', line: 'Synced 214 books', action: { kind: 'open', label: 'Open', prominent: true } });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'done', line: 'Synced 214 books', action: null });
  });

  it('wakes a paused agent with a bordered button, never a filled one', () => {
    const agent = working({ state: 'hibernated', endedAt: AT, hibernated: { at: AT, by: 'you', byId: null } });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'paused', line: null, action: { kind: 'wake', label: 'Wake', prominent: false } });
  });

  it('wakes a done or exited agent with a bordered Wake, and gives a reviewer whose round ended none', () => {
    const wake = { kind: 'wake', label: 'Wake', prominent: false };
    expect(calmFace(working({ state: 'done', endedAt: AT }), 'explicit').action).toEqual(wake);
    expect(calmFace(working({ state: 'failed', endedAt: AT, exitCode: 1 }), 'explicit').action).toEqual(wake);
    expect(calmFace(working({ state: 'done', endedAt: AT, reviewOf: 'impl' }), 'explicit').action).toBeNull();
    expect(calmFace(working({ state: 'done', endedAt: AT, shellHarness: 'claude' }), 'explicit').action).toBeNull();
  });

  it('says how and when an agent exited on an error, its code only when it is not 0', () => {
    expect(calmFace(working({ state: 'failed', endedAt: AT, exitCode: 1, notice: null }), 'explicit').line).toBe(`Error (code 1) · ${clockTime(AT)}`);
    expect(calmFace(working({ state: 'failed', endedAt: AT, exitCode: 0, notice: null }), 'explicit').line).toBe(`Error · ${clockTime(AT)}`);
  });

  it('gives an agent its clock wakes Wake now, shown on hover only, and none once its clock is off', () => {
    const scheduled = { ...galleryAgent('scheduled'), subagents: [], pullRequests: [] };
    expect(calmFace(scheduled, 'explicit').action).toEqual({ kind: 'wake', label: 'Wake now', prominent: false, onHover: true });
    expect(calmFace({ ...scheduled, schedule: { ...scheduled.schedule!, enabled: false } }, 'explicit').action).toBeNull();
  });

  it('draws one its clock pauses between runs, or one ended with its clock on, as Scheduled with Wake now on hover', () => {
    const { schedule } = galleryAgent('scheduled');
    for (const sleeping of [working({ state: 'hibernated', endedAt: AT, schedule: { ...schedule!, hibernates: true } }), working({ state: 'done', endedAt: AT, schedule })]) {
      const face = calmFace(sleeping, 'explicit');
      expect(face.status).toBe('scheduled');
      expect(face.action).toEqual({ kind: 'wake', label: 'Wake now', prominent: false, onHover: true });
    }
  });

  it('offers to continue on credits, bordered, while a usage limit stops it', () => {
    expect(calmFace(working({ state: 'rate-limited' }), 'explicit')).toEqual({
      status: 'paused',
      line: 'Usage limit',
      action: { kind: 'credits', label: 'Continue on credits', prominent: false },
    });
  });

  it('pauses a reviewer while the agent it reviews works, saying so', () => {
    const reviewer = working({ state: 'idle', reviewOf: 'impl' });
    expect(calmFace(reviewer, 'explicit', { name: 'Fix login redirect', state: 'running', endedAt: null })).toEqual({ status: 'paused', line: 'Waits for Fix login redirect', action: null });
  });

  it('shows a notice as a problem’s line', () => {
    const agent = working({ state: 'failed', notice: 'Its process crashed (exit code 1).' });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'problem', line: 'Its process crashed (exit code 1).', action: null });
  });

  it('offers Try again, bordered, on a start that failed, with the harness’s last words as the line', () => {
    const agent = working({ state: 'failed', endedAt: AT, exitCode: 1, startup: { output: 'ANTHROPIC_API_KEY not set', failed: true } });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'problem', line: 'ANTHROPIC_API_KEY not set', action: { kind: 'retry', label: 'Try again', prominent: false } });
  });

  it('says what a starting agent is doing', () => {
    const agent = working({ state: 'starting', startup: { output: '', failed: false } });
    expect(calmFace(agent, 'explicit')).toEqual({ status: 'working', line: 'Starting Claude…', action: null });
  });

  it('says when a scheduled agent runs next is the clock’s job, not the line', () => {
    // Its one button, Wake now, shows only on hover.
    expect(calmFace(galleryAgent('scheduled'), 'explicit')).toEqual({ status: 'scheduled', line: null, action: { kind: 'wake', label: 'Wake now', prominent: false, onHover: true } });
  });

  it('fills a button only while the agent needs you', () => {
    for (const state of ['running', 'thinking', 'idle', 'done', 'rate-limited', 'hibernated', 'scheduled', 'failed', 'on-command'] as const) {
      const face = calmFace({ ...galleryAgent(state), pullRequests: [] }, 'explicit');
      if (face.status !== 'needs-you') expect(face.action?.prominent ?? false, state).toBe(false);
    }
  });
});

describe('technicalLine', () => {
  it('names its AI and model, branch, pull requests, raw state and exit code, in that order', () => {
    const agent = working({
      model: 'opus',
      branch: 'docs/onboarding',
      state: 'done',
      endedAt: AT,
      exitCode: 0,
      pullRequests: [{ number: 43, title: 'Docs', url: '', state: 'open', checks: 'passing' }],
    });
    expect(technicalLine(agent)).toBe('Claude · Opus · ⑂ docs/onboarding · PR #43 ✓ · done · exit 0');
  });

  it('says the default model, and a failing or pending check', () => {
    const agent = working({
      harness: 'codex',
      branch: 'fix-it',
      pullRequests: [
        { number: 7, title: 'a', url: '', state: 'open', checks: 'failing' },
        { number: 8, title: 'b', url: '', state: 'draft', checks: 'pending' },
      ],
    });
    expect(technicalLine(agent)).toBe('Codex · default model · ⑂ fix-it · PR #7 ✗ · PR #8 … · running');
  });

  it('names its reasoning effort after its model, and when it takes a new one', () => {
    expect(technicalLine(working({ model: 'opus', effort: 'max', branch: 'b' }))).toBe('Claude · Opus · Max reasoning · ⑂ b · running');
    expect(technicalLine(working({ effort: 'low', effortPending: 'after-turn', branch: 'b' }))).toBe('Claude · default model · Low reasoning after this turn · ⑂ b · running');
    expect(technicalLine(working({ harness: 'codex', effort: 'high', effortPending: 'restart', branch: 'b' }))).toBe('Codex · default model · High reasoning on restart · ⑂ b · running');
  });

  it('says when it shares a folder rather than having a worktree of its own', () => {
    expect(technicalLine(working({ plainFolder: true, branch: '' }))).toBe('Claude · default model · shared folder, no worktree · running');
  });
});

describe('calmShellFace', () => {
  const running = { ...SHELL, endedPanes: [], stoppedPanes: [] };

  it('gives a running shell no status, line or button: it is a prompt, not work', () => {
    expect(calmShellFace(running)).toEqual({ status: null, line: null, resume: false });
  });

  it('asks the user to resume a shell a restart stopped, as the calm tile does an agent', () => {
    expect(calmShellFace({ ...running, stoppedPanes: ['left'] })).toEqual({ status: 'needs-you', line: 'Stopped by a restart', resume: true });
  });

  it('calls a shell done once every pane has ended, with nothing to press', () => {
    expect(calmShellFace({ ...running, endedPanes: ['left', 'right'] })).toEqual({ status: 'done', line: 'Every pane has ended', resume: false });
  });

  it('ignores an ended id for a pane that has left its layout', () => {
    const stale = { ...running, endedPanes: ['gone'] };
    expect(calmShellFace(stale).status).toBeNull();
    expect(shellPanesLine(stale)).toBe('2 panes');
  });

  it('counts its panes and the live ones for the technical layer', () => {
    expect(shellPanesLine(running)).toBe('2 panes');
    expect(shellPanesLine({ ...running, endedPanes: ['right'] })).toBe('2 panes · 1 live');
  });
});

describe('huddleCalmFace', () => {
  const face = { status: 'needs-you' as const, word: 'Asks you', line: 'Its own line', action: { kind: 'open' as const, label: 'Answer', prominent: true } };
  const own = (over: Partial<Pick<HuddleAsk, 'wordKind' | 'merged' | 'word' | 'line'>>) => ({ wordKind: 'rest' as const, merged: false, word: 'Idle', line: undefined, ...over });

  it("reads Ready to merge as done in the huddle's word, with no button of the chat's", () => {
    expect(huddleCalmFace(face, own({ wordKind: 'merge', word: 'Ready to merge', line: 'Its pull request passed.' }))).toEqual({ status: 'done', word: 'Ready to merge', line: 'Its pull request passed.', action: null });
  });

  it("keeps the chat's own face for news alone, with the news as its line", () => {
    expect(huddleCalmFace(face, own({ line: 'Two new comments' }))).toEqual({ ...face, line: 'Two new comments' });
    expect(huddleCalmFace(face, own({}))).toEqual(face);
  });

  it("takes its crew's word, never dropping its button, while its crew works", () => {
    expect(huddleCalmFace(face, own({ wordKind: 'run', word: 'Reviewer working' }))).toEqual({ status: 'working', word: 'Reviewer working', line: 'Its own line', action: face.action });
  });

  it("drops the chat's word, never its button, when the huddle's status differs from the chat's", () => {
    expect(huddleCalmFace(face, own({ wordKind: 'failed', word: 'Failed' }))).toEqual({ status: 'problem', line: 'Its own line', action: face.action });
  });
});
