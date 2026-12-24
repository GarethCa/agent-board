import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { IntakeLimitSlot } from '@agent-board/daemon/protocol';
import { RunningSlots } from './LimitSheet';

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const slot = (itemId: string, cutOff: string | null): IntakeLimitSlot => ({ itemId, title: `Item ${itemId}`, agent: itemId, job: null, since: '2026-12-01T09:00:00.000Z', cutOff });
const drawn = (slots: IntakeLimitSlot[]) => renderToStaticMarkup(createElement(RunningSlots, { slots, now: NOW }));

describe('the slots a limit sheet lists', () => {
  it('says which agent a restart cut off, and what frees its slot, and nothing of the others', () => {
    const why = 'Writer was cut off by a restart: message it, or stop it, to free its slot';
    const html = drawn([slot('one', why), slot('two', null)]);
    expect(html).toContain(`${why}.`);
    expect(html.match(/cut off/g)).toHaveLength(1);
    expect(html).toContain('Item two');
    expect(drawn([slot('two', null)])).not.toContain('cut off');
  });
});
