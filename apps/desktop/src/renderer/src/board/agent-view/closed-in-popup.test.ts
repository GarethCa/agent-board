import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClosedTab } from '../../session/closed-tabs';
import { takeHandedTabs } from '../../session/reopen-tab';
import { closedInPopUp } from './closed-in-popup';

const popUp = (now: Partial<Parameters<typeof closedInPopUp>[0]> = {}) => {
  const pick = vi.fn();
  return { pick, host: closedInPopUp({ own: 'chat', helpers: ['helper', 'away'], popped: ['away'], views: ['activity', 'review'], shown: ['chat'], pick, ...now }) };
};
const row = (key: string): ClosedTab => ({ id: `row-${key}`, owner: 'agent:chat', at: undefined, tab: { kind: 'row', key } });
const web = (session: string): ClosedTab => ({ id: `web-${session}`, owner: `agent:${session}`, at: undefined, tab: { kind: 'surface', surface: { kind: 'web', id: 'w', url: 'https://example.com' } } });

afterEach(() => ['chat', 'helper', 'outsider'].forEach((id) => takeHandedTabs(`agent:${id}`)));

describe('the closed tabs of a pop-up', () => {
  it('are one list for its row and every session it shows', () => {
    expect(popUp().host.window).toBe('agent:chat');
  });

  it('reopen a view or a helper while the pop-up still has it', () => {
    const { host, pick } = popUp();
    expect([row('review'), row('helper'), row('gone'), row('away')].map(host.can)).toEqual([true, true, false, false]);
    host.show(row('review'));
    expect(pick).toHaveBeenCalledExactlyOnceWith('review');
  });

  it('reopen in the session they were closed in, which comes on', () => {
    const { host, pick } = popUp();
    expect([web('chat'), web('helper'), web('away'), web('outsider')].map(host.can)).toEqual([true, true, false, false]);
    host.show(web('helper'));
    expect(pick).toHaveBeenCalledExactlyOnceWith('helper');
    expect(takeHandedTabs('agent:helper')).toEqual([web('helper')]);
  });

  it('reopen beside, in a session shown there, leaving what each side shows', () => {
    const { host, pick } = popUp({ shown: ['chat', 'outsider'] });
    expect(host.can(web('outsider'))).toBe(true);
    host.show(web('outsider'));
    expect(pick).not.toHaveBeenCalled();
    expect(takeHandedTabs('agent:outsider')).toEqual([web('outsider')]);
  });
});
