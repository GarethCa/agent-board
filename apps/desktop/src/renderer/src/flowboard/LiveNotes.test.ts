import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HeldLet, LiveRow } from './flow-board-live';
import { LiveNotes, type StepLive } from './LiveNotes';

const letGo = (does: HeldLet['does'], tells = ''): HeldLet => ({ does, tells, paused: false, heldAt: '2026-12-01T10:00:00.000Z', version: 1 });
const item = (title: string, way: HeldLet | null = letGo('on'), why: string | null = null): LiveRow => ({ itemId: title, title, why, let: way });
const actions = { onWay: () => undefined, onLet: async () => undefined, onDrop: async () => undefined, onFollow: () => undefined };
const drawn = (live: StepLive) => renderToStaticMarkup(createElement(LiveNotes, { flowId: 'f', stepId: 's', live, actions, top: 0, inside: true }));

describe('what a step shows live', () => {
  it('gives each held item its own OK and Drop, named for it, with why it stopped and where OK sends it', () => {
    const html = drawn({ stuck: null, gone: [], held: [item('Slow login', letGo('again', 'Run it again from Sort'), 'the step failed')] });
    expect(html).toContain('title="Run it again from Sort"');
    expect(html).toContain('aria-label="OK Slow login"');
    expect(html).toContain('aria-label="Drop Slow login"');
    expect(html).toContain('the step failed');
  });

  it('says Done, never OK, for an item with no one way on', () => {
    const html = drawn({ stuck: null, gone: [], held: [item('Slow login', letGo('done'))] });
    expect(html).toContain('aria-label="Done Slow login"');
    expect(html).toContain('aria-label="Drop Slow login"');
    expect(html).not.toContain('OK Slow login');
  });

  it('keeps the place of an OK that cannot be pressed yet, with Drop beside it', () => {
    const paused = drawn({ stuck: null, gone: [], held: [item('Slow login', { ...letGo('on', 'Resume the flow to let this go on'), paused: true })] });
    const notRead = drawn({ stuck: null, gone: [], held: [item('Slow login', null)] });
    for (const html of [paused, notRead]) {
      expect(html).toContain('aria-label="OK Slow login"');
      expect(html).toContain('aria-label="Drop Slow login"');
      expect(html.match(/disabled=""/g)).toHaveLength(1);
    }
    expect(paused).toContain('title="Resume the flow to let this go on"');
  });

  it('gives an item whose destination is gone only Drop, and its reason when it is its own', () => {
    const html = drawn({ stuck: null, gone: [item('Slow login', null, 'its zone is gone')], held: [] });
    expect(html).toContain('its zone is gone');
    expect(drawn({ stuck: null, gone: [item('Slow login', null)], held: [] })).not.toContain('title=""');
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Trail of Slow login"');
    expect(html).toContain('aria-label="Drop Slow login"');
    expect(html).not.toContain('Waiting for your approval');
  });

  it('shows three held items and counts the rest', () => {
    const html = drawn({ stuck: null, gone: [], held: ['a', 'b', 'c', 'd', 'e'].map((title) => item(title)) });
    expect(html.match(/aria-label="Drop /g)).toHaveLength(3);
    expect(html).toContain('2 more after these');
  });

  it('says why a step is stuck, its first way out as the main button', () => {
    const html = drawn({ stuck: { title: 'Stuck 40 min', why: '3 waiting.', ways: [{ does: 'link', label: 'Open PR #7', url: 'https://example.com' }, { does: 'raise', label: 'Raise the cap to 3', cap: 'atATime', to: 3 }] }, gone: [], held: [] });
    expect(html).toContain('3 waiting.');
    expect(html).toMatch(/data-variant="primary"[^>]*>(<[^>]*>)*Open PR #7/);
    expect(html).toMatch(/data-variant="secondary"[^>]*>(<[^>]*>)*Raise the cap to 3/);
  });
});
