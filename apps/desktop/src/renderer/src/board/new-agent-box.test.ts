import { describe, expect, it } from 'vitest';
import type { Zone } from '@agent-board/daemon/protocol';
import { closeBox, openBox, openIfNone, zoneChanged } from './new-agent-box';

const zone = (id: string, fields: Partial<Zone> = {}) => ({ id, codexBypassHookTrust: true, ...fields }) as Zone;

describe('a New agent box whose start is answered late', () => {
  const first = openBox({ zone: zone('payments') });
  const second = openBox({ zone: zone('payments') });

  it('closes itself', () => {
    expect(closeBox(first.id)(first)).toBeUndefined();
  });

  it('leaves open one opened since, in the same zone too', () => {
    expect(closeBox(first.id)(second)).toBe(second);
    expect(closeBox(first.id)(undefined)).toBeUndefined();
  });

  it('is still itself once its zone’s setting is saved, and gives that zone to no other', () => {
    const saved = zone('payments', { codexBypassHookTrust: false });
    const after = zoneChanged(first.id, saved)(first);
    expect(after?.zone).toBe(saved);
    expect(closeBox(first.id)(after)).toBeUndefined();
    const elsewhere = openBox({ zone: zone('ledger') });
    expect(zoneChanged(first.id, saved)(elsewhere)).toBe(elsewhere);
    expect(zoneChanged(first.id, saved)(undefined)).toBeUndefined();
  });
});

describe('a New agent request from another window', () => {
  it('opens a box when none is open', () => {
    expect(openIfNone({ zone: zone('ledger'), name: 'Totals' })(undefined)).toMatchObject({ zone: { id: 'ledger' }, name: 'Totals' });
  });

  it.each(['payments', 'ledger'])('for %s leaves one already open as it is, with what is typed in it', (id) => {
    const typedIn = openBox({ zone: zone('payments') });
    expect(openIfNone({ zone: zone(id), name: 'Totals' })(typedIn)).toBe(typedIn);
  });
});
