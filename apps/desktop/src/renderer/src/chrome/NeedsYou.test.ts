import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { setControlsAway } from '../board/controls-away';
import { NeedsYou, type NeedsYouProps } from './NeedsYou';

const noop = () => undefined;
const island = (here: number, elsewhereCount: number): string => {
  const needs: NeedsYouProps['needs'] = { here, agents: [], elsewhere: [], elsewhereCount, byBoard: new Map() };
  return renderToStaticMarkup(createElement(NeedsYou, { agents: [], needs, onOpen: noop, onOpenBoard: noop, onSettings: noop, onMaster: noop, masterOpen: false }));
};
const PILL = 'data-testid="inbox-count"';
const ELSEWHERE = 'data-testid="needs-you-elsewhere-count"';
const EYE = 'aria-label="Bring the controls back"';

afterEach(() => setControlsAway(false));

describe('the top-right island with the controls away', () => {
  it('is the eye alone, and quiet, while no one needs you', () => {
    setControlsAway(true);
    const html = island(0, 0);
    expect(html).toContain(EYE);
    expect(html).toContain('data-quiet');
    for (const gone of [PILL, ELSEWHERE, 'data-testid="master-button"', 'aria-label="Settings"']) expect(html).not.toContain(gone);
  });

  it('keeps the count of who needs you here', () => {
    setControlsAway(true);
    const html = island(2, 0);
    expect(html).toContain(PILL);
    expect(html).toContain('2 need you');
    expect(html).not.toContain('data-quiet');
  });

  it('keeps the count of who needs you on other boards, and is not quiet', () => {
    setControlsAway(true);
    const html = island(0, 1);
    expect(html).toContain(ELSEWHERE);
    expect(html).toContain('+1 elsewhere');
    expect(html).toContain(EYE);
    expect(html).not.toContain('data-quiet');
  });

  it('has everything and no way back to offer while they are shown', () => {
    const html = island(0, 1);
    for (const shown of [PILL, ELSEWHERE, 'data-testid="master-button"', 'aria-label="Settings"']) expect(html).toContain(shown);
    expect(html).not.toContain(EYE);
  });
});
