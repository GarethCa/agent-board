import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { ToastProvider, TooltipProvider } from '../ui';
import { AskBox, SheetStarts } from './SheetStarts';

const RUNNING = { sessionId: 'chat', name: 'Implementer', boardId: 'here', endedAt: null, status: null } as unknown as Agent;
const starts = (drawn: boolean, agents: Agent[] = [RUNNING]) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(ToastProvider, null, createElement(SheetStarts, { whiteboard: { id: 'w1', title: 'Plan', huddle: null } as Whiteboard, agents, boardId: 'here', drawn, onStart: () => {} })),
    ),
  );

describe('the ways to start a blank whiteboard', () => {
  it('are a card of either kind, or an agent', () => {
    const html = starts(false);
    expect(html).toContain('Draw here, or start with');
    for (const name of ['Mermaid', 'Markdown', 'Ask an agent']) expect(html).toContain(name);
    expect(html).not.toContain('disabled');
  });

  it('go once something is drawn', () => {
    expect(starts(true)).not.toContain('whiteboard-empty');
  });

  it('say that no agent is running on this board to ask', () => {
    expect(starts(false, [{ ...RUNNING, boardId: 'there' }])).toContain('No agent is running on this board');
  });
});

describe('the box an agent is asked in', () => {
  const box = (props: Partial<Parameters<typeof AskBox>[0]>) =>
    renderToStaticMarkup(createElement(AskBox, { offered: [RUNNING], to: undefined, onTo: () => {}, text: 'A cart', onText: () => {}, busy: false, error: undefined, onSend: () => {}, ...props }));

  it('can send once an agent is picked and something is asked', () => {
    expect(box({})).toMatch(/<button[^>]* disabled/);
    expect(box({ to: RUNNING, text: ' ' })).toMatch(/<button[^>]* disabled/);
    expect(box({ to: RUNNING })).not.toMatch(/<button[^>]* disabled/);
  });

  it('says why one that waits on the user cannot be asked, and does not send', () => {
    const html = box({ to: { ...RUNNING, state: 'needs-permission' } });
    expect(html).toContain('Waiting on a permission prompt');
    expect(html).not.toContain('It is busy');
    expect(html).toMatch(/<button[^>]* disabled/);
  });

  it('says when a busy one gets it, as its harness takes a message mid-turn, and sends', () => {
    const claude = box({ to: { ...RUNNING, state: 'running', harness: 'claude' } });
    expect(claude).toContain('It is busy: your message is taken at its next step.');
    expect(claude).not.toMatch(/<button[^>]* disabled/);
    expect(box({ to: { ...RUNNING, state: 'running', harness: 'codex' } })).toContain('It is busy: your message is delivered when the turn ends.');
  });

  it('keeps the words and says why, when they could not be sent', () => {
    const html = box({ to: RUNNING, error: 'It has ended.' });
    expect(html).toContain('Could not send it: It has ended.');
    expect(html).toContain('A cart</textarea>');
  });
});
