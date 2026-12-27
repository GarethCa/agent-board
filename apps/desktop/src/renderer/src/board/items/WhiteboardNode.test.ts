import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { ToastProvider, TooltipProvider } from '../../ui';
import { createWhiteboardStore } from '../../whiteboard/whiteboard-store';
import { WhiteboardStoreContext } from '../../whiteboard/whiteboards';
import { QueueBoardContext } from './queue-board';
import type { FrameLook } from './whiteboard-frame';
import { WhiteboardFrame } from './WhiteboardNode';

const STORE = {
  ...createWhiteboardStore({ list: () => Promise.resolve([]), read: () => Promise.reject(new Error('not read')), history: () => Promise.resolve([]), onChanged: () => () => {} }),
  all: () =>
    new Map([
      ['w1', { id: 'w1', title: 'Checkout flow', items: 14, huddle: null } as Whiteboard],
      ['tab', { id: 'tab', title: 'Plan', items: 2, huddle: 'chat' } as Whiteboard],
    ]),
};

const whole = (look: FrameLook, drawn: boolean, id: string) =>
  createElement(
    WhiteboardStoreContext,
    { value: STORE },
    createElement(TooltipProvider, null, createElement(ToastProvider, null, createElement(ReactFlowProvider, null, createElement(WhiteboardFrame, { id, look, drawn, marks: false, onOpen: () => {} })))),
  );
const frame = (look: FrameLook, drawn: boolean, id = 'w1') => renderToStaticMarkup(whole(look, drawn, id));

describe("a whiteboard's frame on the board", () => {
  it('names it, counts what is on it, and draws it live', () => {
    const html = frame('full', true);
    expect(html).toContain('Checkout flow');
    expect(html).toContain('14 items');
    expect(html).toContain('data-testid="whiteboard-sheet"');
    expect(html).not.toContain('whiteboard-frame-name');
  });

  it('draws nothing of the sheet while it cannot be seen', () => {
    expect(frame('full', false)).not.toContain('whiteboard-sheet');
  });

  it('says its name at the foot from further out, and is only its icon from further still', () => {
    expect(frame('named', true)).toContain('whiteboard-frame-name');
    const far = frame('icon', false);
    expect(far).toContain('whiteboard-frame-icon');
    expect(far).not.toContain('whiteboard-frame-name');
    // Its icon alone doesn't say which it is.
    expect(far).toContain('title="Checkout flow"');
    expect(frame('named', true)).not.toContain('title="Checkout flow"');
  });

  it('names the huddle it is also a tab of, and none for one that is only on the board', () => {
    const agents = [{ sessionId: 'chat', name: 'Implementer' } as Agent];
    const drawn = (id: string) => renderToStaticMarkup(createElement(QueueBoardContext, { value: { agents, fedCrews: [], openAgent: () => {}, openLink: () => {} } }, whole('full', false, id)));
    expect(drawn('tab')).toContain('in Implementer’s huddle');
    expect(drawn('tab')).toContain('aria-label="Open it in Implementer’s huddle"');
    expect(drawn('w1')).not.toContain('whiteboard-frame-huddle');
  });

  it('is still a whiteboard before its title is known', () => {
    expect(frame('full', false, 'w2')).toContain('aria-label="Whiteboard: Whiteboard"');
  });
});
