import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIX_LABEL, NOT_SAVED, PICK_LABEL } from './flow-board-problems';
import { StepProblem, type ShownProblem } from './StepProblem';

const html = (fix: ShownProblem['fix']) => renderToStaticMarkup(createElement(StepProblem, { problem: { title: 'Issues have nowhere to go', text: 'They would stop here.', fix } }));

describe('why a step’s change was not saved', () => {
  it('is written out in full on the step, never left to a tooltip', () => {
    expect(html(null)).toContain('role="alert"');
    for (const words of ['Issues have nowhere to go', 'They would stop here.', NOT_SAVED]) expect(html(null)).toContain(words);
    expect(html(null)).not.toContain('title=');
  });

  it('has its fix buttons only when one press can fix it', () => {
    expect(html(null)).not.toContain('<button');
    const fixable = html({ onYourOk: () => undefined, entries: [], label: 'Issues: what next?', pick: PICK_LABEL });
    for (const label of [FIX_LABEL, PICK_LABEL]) expect(fixable).toContain(label);
  });
});
