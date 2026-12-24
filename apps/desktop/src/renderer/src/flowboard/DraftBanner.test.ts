import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { DraftBanner, keepBlocked } from './DraftBanner';

const drafted = (...guesses: string[]) => ({ name: 'Support', draft: { drafter: { tileId: 't', name: 'Drafter' }, assumptions: guesses.map((text) => ({ text })) } }) as unknown as IntakeFlow;
const banner = (flow: IntakeFlow, problem?: Parameters<typeof keepBlocked>[0]) =>
  renderToStaticMarkup(createElement(DraftBanner, { draft: { flow, blocked: keepBlocked(problem), onKeep: () => undefined, onDiscard: () => undefined }, children: 'Support' }));
/** The banner's Keep button, drawn for a flow whose last change was refused for `problem`. */
const keep = (problem: Parameters<typeof keepBlocked>[0]) => /<button(?:(?!<button).)*Keep/s.exec(banner(drafted(), problem))![0];

describe('a draft’s banner', () => {
  it('says an agent drafted it and that nothing comes in yet, with Discard and Keep', () => {
    const html = banner(drafted());
    expect(html).toContain('An agent drafted this. Nothing comes in until you keep it.');
    expect(html).toMatch(/Discard.*Keep/s);
    expect(html).not.toContain('<details');
  });

  it('lists what its agent guessed, open, to fold away', () => {
    const html = banner(drafted('Mail comes in by a webhook.', 'Upset customers wait.'));
    expect(html).toMatch(/<details[^>]* open=""/);
    expect(html).toContain('Drafter guessed 2 things');
    expect(html).toContain('Mail comes in by a webhook.');
    expect(banner(drafted('Mail comes in by a webhook.'))).toContain('Drafter guessed 1 thing<');
  });
});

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
