import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RowTight, type Tight } from './chip-fit';
import { RepoChip, type RepoValue } from './RepoField';

const chip = (value: RepoValue, reviewedRepo?: string) =>
  renderToStaticMarkup(createElement(RepoChip, { value, reviewedRepo, defaultRepo: null, groupFolder: null, onRecents: () => {}, onPick: () => {}, onError: () => {} }));

describe('the repo chip of New agent', () => {
  const picked: RepoValue = { kind: 'folder', path: '/r/storefront', branch: null };

  it('gives the repo picked, to be changed', () => {
    expect(chip(picked)).toContain('aria-label="Repo: storefront"');
    expect(chip(picked)).not.toContain('aria-disabled');
  });

  it('gives the repo of the agent a reviewer reviews in place of the one picked, and can’t be changed', () => {
    for (const value of [picked, { kind: 'scratch' }, { kind: 'none' }] satisfies RepoValue[]) {
      expect(chip(value, '/r/api')).toContain('aria-label="Repo: api"');
      expect(chip(value, '/r/api')).toContain('aria-disabled="true"');
      expect(chip(value, '/r/api')).toContain('title="The review runs in api, the reviewed agent&#x27;s own repo: /r/api"');
      expect(chip(value, '/r/api')).not.toContain('aria-haspopup');
      expect(chip(value, '/r/api')).not.toContain('storefront');
    }
  });

  it('asks a crew for its repo, which it must have, until one is picked', () => {
    const asks = (value: RepoValue) =>
      renderToStaticMarkup(
        createElement(RepoChip, { value, needed: 'Choose the repo for this crew', defaultRepo: null, groupFolder: null, onRecents: () => {}, onPick: () => {}, onError: () => {} }),
      );
    expect(asks({ kind: 'none' })).toContain('Choose a repo');
    expect(asks({ kind: 'none' })).toContain('aria-label="Repo: none"');
    expect(asks(picked)).toContain('aria-label="Repo: storefront"');
  });

  it('says in its tooltip that the repo is the default only while its row has no room for the tag', () => {
    const inRow = (tight: Tight | undefined, props: Partial<ComponentProps<typeof RepoChip>> = {}) =>
      renderToStaticMarkup(
        createElement(
          RowTight,
          { value: tight },
          createElement(RepoChip, { value: picked, defaultRepo: '/r/storefront', groupFolder: null, onRecents: () => {}, onPick: () => {}, onError: () => {}, ...props }),
        ),
      );
    expect(inRow(undefined)).toContain('title="/r/storefront"');
    for (const tight of ['words', 'lines'] as const) {
      expect(inRow(tight)).toContain('title="/r/storefront (group default)"');
      expect(inRow(tight, { defaultFrom: 'board' })).toContain('title="/r/storefront (board default)"');
      expect(inRow(tight, { defaultRepo: '/r/api' })).toContain('title="/r/storefront"');
      expect(inRow(tight, { reviewedRepo: '/r/storefront' })).not.toContain('default)');
    }
  });
});
