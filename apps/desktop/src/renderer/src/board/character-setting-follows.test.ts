import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageSender, Subagent } from '@agent-board/daemon/protocol';
import { agentFixture } from '../../../../../../packages/daemon/test/agent-fixture';
import { FinishStep } from '../onboarding/FinishStep';
import { WelcomeStep } from '../onboarding/WelcomeStep';
import { AgentMessage } from '../session/AgentMessage';
import { SubagentRow } from '../session/SubagentRow';
import { ShelfTile } from './ShelfTile';

/** The Characters setting as the app keeps it. */
const pick = (style: string) => vi.stubGlobal('localStorage', { getItem: (key: string) => (key === 'agent-board.character-style' ? style : null) });
afterEach(() => vi.unstubAllGlobals());

const nothing = () => {};
const stylesIn = (html: string) => new Set([...html.matchAll(/<svg[^>]*class="character"[^>]*data-style="(\w+)"/g)].map(([, style]) => style));

const message = () => {
  const from: MessageSender = { ref: 'agent:944e1234', name: 'Captain', kind: 'send' };
  return stylesIn(renderToStaticMarkup(createElement(AgentMessage, { text: 'Hello', from })));
};
/** A subagent's robot, standing on its agent's message box. */
const messageBox = (state: Subagent['state'] = 'running') => {
  const subagent: Subagent = { id: 's1', type: 'Explore', state, startedAt: '2026-12-31T00:00:00.000Z', endedAt: null, result: null };
  const row = { agent: agentFixture({ subagents: [subagent] }), text: '', skillsOpen: false, chatTheme: undefined, onTile: false, onShowTerminal: nothing };
  return renderToStaticMarkup(createElement(SubagentRow, row));
};
const onMessageBox = () => stylesIn(messageBox());
const welcome = () => stylesIn(renderToStaticMarkup(createElement(WelcomeStep, { progress: null, onSkip: nothing, onNext: nothing })));
const finish = () => stylesIn(renderToStaticMarkup(createElement(FinishStep, { progress: null, showInMenu: true, onShowInMenu: nothing, onBack: nothing, onEnd: nothing })));
const shelf = () => renderToStaticMarkup(createElement(ShelfTile, { id: 't1', selected: false, agent: agentFixture({}) } as never));

describe('with Little lamp picked', () => {
  beforeEach(() => void pick('lamp'));

  it("a message's sender, the subagents on a message box and the robots in onboarding are Little lamps", () => {
    for (const styles of [message(), onMessageBox(), welcome(), finish()]) expect(styles).toEqual(new Set(['lamp']));
  });

  it('it peeks over a Shelf tile shorter than the others, so its lamp shows', () => {
    expect(shelf()).toMatch(/data-testid="tile-peek" data-style="lamp"><span class="tile-character" data-pose="/);
    expect(shelf()).toMatch(/<svg[^>]*data-style="lamp"[^>]*height="30"/);
  });
});

it('with Characters off, a sender, the subagents on a message box and onboarding stay Classic, and a Shelf tile has no robot', () => {
  pick('off');
  for (const styles of [message(), onMessageBox(), welcome(), finish()]) expect(styles).toEqual(new Set(['bean']));
  expect(shelf()).not.toContain('tile-peek');
});

it("one that needs you on a message box has a speech bubble the row's CSS can hide in the new styles, and none in Classic", () => {
  for (const [style, marked] of [['soft', true], ['lamp', true], ['bean', false]] as const) {
    pick(style);
    const html = messageBox('needs-permission');
    expect(html, style).toContain('data-needs="true"');
    expect(html.includes('class="figure-prop"'), style).toBe(marked);
  }
});
