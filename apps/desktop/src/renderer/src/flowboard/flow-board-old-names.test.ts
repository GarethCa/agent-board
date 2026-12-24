import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { StepBody } from './FlowBoard';
import { StepSheet } from './sheets/StepSheet';

// Flows saved before the hold was renamed still store it as `Your OK`.
const hold = { id: 'ok', kind: 'outcome', outcome: 'hold', name: 'Your OK', config: {} };
const router = { id: 'sort', kind: 'router', name: 'Sort', config: {} };

describe('a hold stored under its old name, as drawn', () => {
  it('reads as your approval on its card', () => {
    const data = { node: { ...hold, kind: 'hold' } } as unknown as ComponentProps<typeof StepBody>['data'];
    const html = renderToStaticMarkup(createElement(StepBody, { data }));
    expect(html).toContain('Waits for you');
    expect(html).not.toContain('Your OK');
  });

  it('reads as your approval in another step’s menu of where it goes', () => {
    const flow = { id: 'flow', graph: { sources: [], nodes: [router, hold], edges: [] } } as unknown as IntakeFlow;
    const props = { flow, stepId: 'sort', outs: [{ answer: 'bug', to: 'ok' }], reads: {}, now: 0, change: () => {}, onClose: () => {}, onDelete: () => {}, onHeight: () => {} };
    const html = renderToStaticMarkup(createElement(StepSheet, props as unknown as ComponentProps<typeof StepSheet>));
    expect(html).toContain('>Your approval</option>');
    expect(html).not.toContain('Your OK');
  });
});
