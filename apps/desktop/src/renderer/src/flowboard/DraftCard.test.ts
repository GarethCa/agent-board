import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { DraftCard, keepBlocked } from './DraftCard';

const flow = { name: 'Support', draft: { drafter: { tileId: 't', name: 'Drafter' }, assumptions: [] } } as unknown as IntakeFlow;
/** The card's Keep button, drawn for a flow whose last change was refused for `problem`. */
const keep = (problem: Parameters<typeof keepBlocked>[0]) =>
  /<button(?:(?!<button).)*Keep/s.exec(renderToStaticMarkup(createElement(DraftCard, { data: { flow, blocked: keepBlocked(problem), onKeep: () => undefined, onDiscard: () => undefined } })))![0];

describe('a draft’s Keep', () => {
  it('can be pressed when nothing is left to fix', () => {
    expect(keep(undefined)).not.toContain('disabled=""');
  });

  it('is off until what stops the flow being saved is fixed, and says which', () => {
    expect(keep({ stepId: 'limit' })).toContain('disabled=""');
    expect(keep({ stepId: null })).toContain('disabled=""');
    expect(keepBlocked({ stepId: 'limit' })).toBe('Fix the red step first');
    expect(keepBlocked({ stepId: null })).toBe('Fix what stops it being saved first');
  });
});
