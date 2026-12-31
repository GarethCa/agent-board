import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { Agent, AgentAsk, AgentStepsWait, PermissionPrompt, PlanSummary } from '@agent-board/daemon/protocol';
import { QuickAsk } from '../board/QuickAsk';
import { TrustRow } from '../board/tile-parts';
import { galleryAgent } from '../board/TileGallery';
import { PlanDecisionBar } from '../plan/PlanTab';
import { LiveActions } from '../session/chat-parts';
import { WakeBusyConfirm } from '../session/RestartAgent';
import { ToastProvider } from '../ui';
import { answerGuard } from './answer-guard';
import { OnCard } from './answer-key';
import { PermissionRow } from './PermissionRow';
import { AcceptBody, ProblemBody } from './request-bodies';
import { RemoveAskRow } from './RemoveAskRow';
import { RowBody } from './row-body';
import { StepsWaitBody } from './StepsWaitBody';

type Guard = ReturnType<typeof answerGuard>;
/** A question that has been up a while. */
const read = (): Guard => {
  const guard = answerGuard();
  guard.settle();
  return guard;
};
const press = (guard: Guard, count = 1) => {
  guard.down(count, true);
  return guard.takes(count);
};
const key = (guard: Guard) => {
  guard.key();
  return guard.takes(0);
};

describe('a press of an answer', () => {
  test('counts at once on a question that has been up a while, by mouse, by key and by a card’s key', () => {
    expect([press(read()), key(read()), read().takes(0)]).toEqual([true, true, true]);
  });

  test('does not count on a question that has only just come, and leaves it ready for the next press', () => {
    const guard = answerGuard();
    expect([press(guard), key(guard), guard.takes(0)]).toEqual([false, false, false]);
    guard.settle();
    expect([press(guard), key(guard)]).toEqual([true, true]);
  });

  test('does not count when it began before the question had been up a while, and ended after', () => {
    const guard = answerGuard();
    guard.down(1, true);
    guard.key();
    guard.settle();
    expect([guard.takes(1), guard.takes(0)]).toEqual([false, false]);
  });

  test('does not count in a quick run whose first was on something else, however long the question was up', () => {
    // As when a row goes from a list and the one under it takes its place.
    const guard = read();
    guard.down(1, false);
    expect([press(guard, 2), press(guard, 3), press(guard, 4)]).toEqual([false, false, false]);
    expect(press(guard, 1)).toBe(true);
  });

  test('does not count in such a run after an earlier press here that did', () => {
    const guard = read();
    expect(press(guard)).toBe(true);
    guard.down(1, false);
    expect(press(guard, 2)).toBe(false);
  });

  test('does not count in a run that began too soon, until a pause starts another', () => {
    const guard = answerGuard();
    expect(press(guard)).toBe(false);
    guard.settle();
    expect([press(guard, 2), press(guard, 3), press(guard, 1), press(guard, 2)]).toEqual([false, false, true, true]);
  });

  test('of a key too soon leaves a card’s keys working', () => {
    const guard = answerGuard();
    expect(key(guard)).toBe(false);
    guard.settle();
    expect(guard.takes(0)).toBe(true);
  });
});

describe('every Allow and Deny, and what else decides something, is in a guarded group, which takes nothing as it comes', () => {
  const AT = '2026-11-13T09:00:00.000Z';
  const prompt: PermissionPrompt = { id: 'p', toolName: 'Bash', toolInput: { command: 'npm test' }, subagent: null, requestedAt: AT, heldUntil: '2026-11-13T09:00:20.000Z', asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null };
  const plan: PermissionPrompt = { ...prompt, toolName: 'ExitPlanMode', plan: '# A plan', sessionGrant: 'auto mode' };
  const agent = galleryAgent('needs-permission');
  const removeAsk: NonNullable<Agent['removeAsk']> = { id: 'r', tiles: [{ sessionId: 's', name: 'old', held: null }], expiresAt: '2026-11-14T09:00:00.000Z' } as never;
  const shown: PlanSummary = { id: 'v2', version: 2, title: 'A plan', format: 'markdown', presentedAt: AT, expiresAt: null, left: false, decision: null, author: 'agent', path: null };
  const questions = [{ question: 'Which cache?', options: ['Redis', 'CDN only'], freeText: false }];
  const ask = { ...questions[0]!, id: 'a', questions, answers: [null], card: null, askedAt: AT, expiresAt: '2026-11-14T09:00:00.000Z' } as AgentAsk;
  const asking: Agent = { ...galleryAgent('waiting'), permissions: [], ask };
  const untrusted: Agent = { ...galleryAgent('waiting'), permissions: [], trustFolder: '/repo', flag: { id: 1, reason: 'Claude asks to trust this folder', at: AT, via: null, to: 'user' } as Agent['flag'] };
  const ready = { ...galleryAgent('waiting'), permissions: [], pullRequests: [{ number: 35, title: 'Tidy', url: 'https://github.com/acme/app/pull/35', state: 'open' }] } as unknown as Agent;
  const outside: Agent = { ...untrusted, trustFolder: null, flag: { ...untrusted.flag!, run: 'npm login' } };
  const now = Date.parse(AT);
  const drawn = {
    'the chat and a subagent’s box': [createElement(LiveActions, { agent, live: { kind: 'permission', prompt }, onShowTerminal: () => {} }), 'Allow'],
    'the chat’s plan': [createElement(LiveActions, { agent, live: { kind: 'permission', prompt: plan }, onShowTerminal: () => {} }), 'Yes, and use auto mode'],
    'Needs you, its cards and the Captain’s panel': [createElement(PermissionRow, { agent, prompt, now }), 'Allow'],
    'their plan': [createElement(PermissionRow, { agent, prompt: plan, now }), 'Yes, and use auto mode'],
    'an ask to remove tiles': [createElement(RemoveAskRow, { agent, ask: removeAsk, now }), 'Deny'],
    'a plan shown on the board': [createElement(PlanDecisionBar, { agent, plan: shown }), 'Approve'],
    'a question in Needs you': [createElement(RowBody, { agent: asking, kind: 'asks', lead: undefined, gated: false, now, onOpen: () => {} }), 'Redis'],
    'a question on a tile': [createElement(QuickAsk, { name: 'Ada', ask, at: 0, onAt: () => {}, actions: { answer: () => {}, send: () => {} }, still: true }), 'Redis'],
    'Claude’s trust screen in Needs you': [createElement(RowBody, { agent: untrusted, kind: 'flagged', lead: undefined, gated: false, now, onOpen: () => {} }), 'Trust folder'],
    'Claude’s trust screen on a tile': [createElement(TrustRow, { fitted: () => {}, folder: '/repo', onTrust: async () => {} }), 'Trust folder'],
    'the answers of a tile’s question, to send': [createElement(QuickAsk, { name: 'Ada', ask, at: 1, onAt: () => {}, actions: { answer: () => {}, send: () => {} }, still: true }), 'Send'],
    'changes to accept': [createElement(ToastProvider, null, createElement(AcceptBody, { agent: ready, gated: false })), 'Accept changes'],
    'a command run outside the app': [createElement(ToastProvider, null, createElement(OnCard.Provider, { value: true }, createElement(RowBody, { agent: outside, kind: 'flagged', lead: undefined, gated: false, now, onOpen: () => {} }))), 'I&#x27;ve done it'],
    'a to-do': [createElement(StepsWaitBody, { wait: { itemId: 'i', kind: 'todo', stepId: 's', text: 'Deploy', title: 'Release' } as AgentStepsWait, agents: [] }), 'Done'],
    'a usage limit in Needs you': [createElement(ProblemBody, { agent: { ...galleryAgent('rate-limited'), harness: 'claude' } }), 'Continue on credits'],
    'Wake over a busy shell': [createElement(WakeBusyConfirm, { message: 'busy', pending: false, onWake: () => {}, onCancel: () => {} }), 'Wake anyway'],
  } as const;

  test.each(Object.entries(drawn))('%s', (_where, [element, answer]) => {
    const html = renderToStaticMarkup(element);
    const [before, after] = html.split(/<span(?: class="[^"]*")? role="group" aria-label="[^"]*" aria-disabled="true">/);
    expect(before).not.toContain(`${answer}<`);
    expect(after).toContain(answer);
  });

  test('a question’s Skip in Needs you, apart from its options', () => {
    const html = renderToStaticMarkup(createElement(RowBody, { agent: asking, kind: 'asks', lead: undefined, gated: false, now, onOpen: () => {} }));
    expect(html).toMatch(/aria-label="Skip" aria-disabled="true"><button[^>]*>Skip</);
  });
});
