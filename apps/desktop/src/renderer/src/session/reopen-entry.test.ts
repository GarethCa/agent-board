import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MenuEntry } from '../ui';
import { aboveLastGroup, NOTHING_TO_REOPEN, ReopenContext, useReopenEntry } from './reopen-entry';
import type { Reopen } from './use-reopening';

function entry(reopen: Reopen): MenuEntry {
  let got: MenuEntry | undefined;
  const Row = () => ((got = useReopenEntry()), null);
  renderToStaticMarkup(createElement(ReopenContext.Provider, { value: reopen }, createElement(Row)));
  return got!;
}

describe('Reopen closed tab, in a tab’s menu', () => {
  it('reopens the last closed tab', () => {
    const reopen = vi.fn();
    const row = entry({ can: true, reopen });
    expect(row).toMatchObject({ label: 'Reopen closed tab', disabled: false });
    if (row !== 'separator' && 'onSelect' in row) row.onSelect();
    expect(reopen).toHaveBeenCalledOnce();
  });

  it('is dimmed with nothing to reopen', () => {
    expect(entry(NOTHING_TO_REOPEN)).toMatchObject({ disabled: true });
  });

  it('is in a group of its own above the last', () => {
    const [rename, close, reopen] = ['Rename', 'Close', 'Reopen closed tab'].map((label): MenuEntry => ({ label, onSelect: () => {} }));
    expect(aboveLastGroup([rename!, 'separator', close!], reopen!)).toEqual([rename, 'separator', reopen, 'separator', close]);
    expect(aboveLastGroup([rename!], reopen!)).toEqual([rename, 'separator', reopen]);
    expect(aboveLastGroup([], reopen!)).toEqual([reopen]);
  });
});
