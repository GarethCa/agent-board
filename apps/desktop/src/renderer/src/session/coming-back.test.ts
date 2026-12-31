import { surfaceKey, type Surface, type WindowLayout } from '@agent-board/daemon/window-layout';
import { describe, expect, it } from 'vitest';
import { goneSince, goneWords, returningTo } from './coming-back.ts';

const OWN: Surface = { kind: 'own' };
const shell: Surface = { kind: 'shell', shellId: 's1' };
const moss: Surface = { kind: 'session', target: { kind: 'agent', id: 'moss' } };
const web: Surface = { kind: 'web', id: 'w', url: 'https://example.com' };
const sheet: Surface = { kind: 'whiteboard', id: 'b1' };

const side = (id: string, tabs: Surface[], active = tabs[0]!): WindowLayout => ({ type: 'pane', id, tabs, active: surfaceKey(active) });
const split = (first: WindowLayout, second: WindowLayout): WindowLayout => ({ type: 'split', id: 'x', direction: 'horizontal', ratio: 0.5, first, second });
const all = () => true;
const label = () => 'Sign up';

describe('coming back to a split', () => {
  it('says once that a tab went while it was away', () => {
    const saved = split(side('a', [OWN]), side('b', [moss]));
    const first = goneSince(returningTo(saved), side('a', [OWN]), all);
    expect(first.gone).toEqual([moss]);
    expect(goneSince(first.next, side('a', [OWN]), all).gone).toEqual([]);
  });

  it('says nothing of a tab that goes after it was seen to be there', () => {
    const saved = split(side('a', [OWN]), side('b', [shell]));
    const { gone, next } = goneSince(returningTo(saved), saved, all);
    expect(gone).toEqual([]);
    expect(goneSince(next, side('a', [OWN]), all).gone).toEqual([]);
  });

  it('waits for a tab whose list is not read yet', () => {
    const saved = split(side('a', [OWN]), side('b', [sheet]));
    const { gone, next } = goneSince(returningTo(saved), saved, (surface) => surface.kind !== 'whiteboard');
    expect(gone).toEqual([]);
    expect(goneSince(next, side('a', [OWN]), all).gone).toEqual([sheet]);
  });

  it('says nothing of a screen that was not split', () => {
    expect(goneSince(returningTo(side('a', [OWN, shell])), side('a', [OWN]), all).gone).toEqual([]);
  });

  it('says what went, and what is there now', () => {
    const alone = split(side('a', [OWN]), side('b', [moss]));
    expect(goneWords([moss], alone, side('a', [OWN]), label)).toBe('An agent was removed, so its side closed.');
    const showing = split(side('a', [OWN]), side('b', [shell, web]));
    expect(goneWords([shell], showing, split(side('a', [OWN]), side('b', [web])), label)).toBe('A shell ended. Sign up is in its place.');
    const behind = split(side('a', [OWN]), side('b', [shell, web], web));
    expect(goneWords([shell], behind, split(side('a', [OWN]), side('b', [web])), label)).toBe('A shell ended.');
    expect(goneWords([], alone, alone, label)).toBeUndefined();
  });

  it('says several in one line', () => {
    const saved = split(side('a', [OWN]), split(side('b', [moss]), side('c', [shell])));
    expect(goneWords([moss, shell], saved, side('a', [OWN]), label)).toBe('2 tabs have gone, so 2 sides closed.');
    expect(goneWords([moss, shell], split(side('a', [OWN, shell]), side('b', [moss])), side('a', [OWN]), label)).toBe('2 tabs have gone, so a side closed.');
    expect(goneWords([moss, shell], split(side('a', [OWN]), side('b', [moss, shell, web])), split(side('a', [OWN]), side('b', [web])), label)).toBe('2 tabs have gone.');
  });
});
