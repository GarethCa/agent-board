import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { chipPill, FoldedChip } from './FoldedChip';
import { TileActionsContext, type TileActions } from './tile';
import { galleryAgent } from './TileGallery';

const ended = (extra: Partial<Agent>) => ({ endedAt: 'then', exitCode: 0, state: 'done', pullRequests: [], ...extra }) as Agent;

describe('chipPill', () => {
  it('says ended for an ended agent, with its exit code', () => {
    expect(chipPill(ended({}))).toEqual({ state: 'done', label: 'ended · exit 0' });
    expect(chipPill(ended({ exitCode: 1, state: 'failed' }))).toEqual({ state: 'failed', label: 'ended · exit 1' });
  });

  it('says merged only when all its own pull requests are', () => {
    const pr = (state: string) => ({ number: 1, title: '', url: '', state, checks: 'passing' }) as Agent['pullRequests'][number];
    expect(chipPill(ended({ pullRequests: [pr('merged'), pr('open')] }))).toEqual({ state: 'done', label: 'ended · exit 0' });
    expect(chipPill(ended({ pullRequests: [pr('merged'), pr('merged')] }))).toEqual({ state: 'done', label: 'merged' });
  });

  it('says merged once its own pull request is', () => {
    const merged = { number: 1, title: '', url: '', state: 'merged', checks: 'passing' } as Agent['pullRequests'][number];
    expect(chipPill(ended({ pullRequests: [merged] }))).toEqual({ state: 'done', label: 'merged' });
  });

  it('says cleaned up once its worktree was removed, which its merged pull request led to', () => {
    const merged = { number: 1, title: '', url: '', state: 'merged', checks: 'passing' } as Agent['pullRequests'][number];
    expect(chipPill(ended({ pullRequests: [merged], cleanedUp: { at: 'then' } }))).toEqual({ state: 'done', label: 'cleaned up' });
  });
});

describe('the tooltip of a folded chip', () => {
  const draw = (extra: Partial<Agent>) =>
    renderToStaticMarkup(createElement(TileActionsContext, { value: {} as TileActions }, createElement(FoldedChip, { id: 'agent:a', agent: { ...galleryAgent('done'), name: 'Tidy up', notice: null, ...extra } })));

  it('says its worktree was cleaned up, and only then', () => {
    expect(draw({ cleanedUp: { at: '2026-12-22T10:00:00.000Z' } })).toContain('title="Tidy up: worktree cleaned up, click to unfold"');
    expect(draw({})).toContain('title="Tidy up: click to unfold"');
  });
});

describe('a click on a folded chip', () => {
  /** The chip's own element, as it draws it, and the fold setter it was given. */
  function drawChip() {
    const setFolded = vi.fn();
    let chip: ReactElement<{ onClick(event: object): void }> | undefined;
    const Probe = () => {
      chip = FoldedChip.type({ id: 'agent:a', agent: galleryAgent('done') }) as typeof chip;
      return null;
    };
    renderToStaticMarkup(createElement(TileActionsContext, { value: { setFolded } as unknown as TileActions }, createElement(Probe)));
    return { chip: chip!, setFolded };
  }
  /** A click whose target is, or isn't, inside the chip on the page. */
  const click = (inside: boolean) => ({ target: {}, currentTarget: { contains: () => inside } });

  it('unfolds it', () => {
    const { chip, setFolded } = drawChip();
    chip.props.onClick(click(true));
    expect(setFolded).toHaveBeenCalledExactlyOnceWith('agent:a', false);
  });

  it('leaves it folded when the click was on a row of its menu, drawn outside it', () => {
    const { chip, setFolded } = drawChip();
    chip.props.onClick(click(false));
    expect(setFolded).not.toHaveBeenCalled();
  });
});
