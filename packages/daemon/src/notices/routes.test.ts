import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QuietHours } from '../protocol.ts';
import { quietUntil, routesFromSwitches, routesNow, withRoute } from './routes.ts';

const NOWHERE = { stuck: [], merged: [] };
const both = { notifications: true, alertBanners: true };

describe('where each event goes', () => {
  it('follows the two switches until it is set by event', () => {
    expect(routesFromSwitches(both)).toEqual({ ...NOWHERE, 'needs-you': ['banners'], finished: ['banners'] });
    expect(routesFromSwitches({ notifications: true, alertBanners: false })).toEqual({ ...NOWHERE, 'needs-you': ['banners'], finished: [] });
    // The first switch was for every banner.
    expect(routesFromSwitches({ notifications: false, alertBanners: true })).toEqual({ ...NOWHERE, 'needs-you': [], finished: [] });
  });

  it('is what was set by event, while the switches are as they were written with it', () => {
    const saved = { routes: { 'needs-you': [], finished: ['banners', 'c1'] }, beside: { notifications: false, alertBanners: true }, set: ['finished' as const] };
    expect(routesNow(saved, { notifications: false, alertBanners: true })).toEqual({ ...NOWHERE, 'needs-you': [], finished: ['banners', 'c1'] });
  });

  it('takes banners from a switch changed since, by an older daemon or the old page, and leaves the other channels', () => {
    const saved = { routes: { 'needs-you': ['c1'], finished: ['banners', 'c1'] }, beside: { notifications: false, alertBanners: true }, set: ['finished' as const] };
    expect(routesNow(saved, both)).toEqual({ ...NOWHERE, 'needs-you': ['banners', 'c1'], finished: ['banners', 'c1'] });
    expect(routesNow(saved, { notifications: false, alertBanners: false })).toEqual({ ...NOWHERE, 'needs-you': ['c1'], finished: ['c1'] });
  });
});

describe('where an event with no switch of its own goes', () => {
  const both = { notifications: true, alertBanners: true };
  const saved = { routes: { 'needs-you': ['banners'], finished: ['banners'], stuck: ['banners', 'c1'], merged: ['c1'] }, beside: both, set: ['stuck' as const] };

  it('is nowhere until it is set, also when the others were set before there was one', () => {
    expect(routesNow({ routes: { 'needs-you': ['c1'], finished: [] }, beside: both, set: [] }, both)).toEqual({ ...NOWHERE, 'needs-you': ['c1'], finished: [] });
  });

  it('stays as set when the switch of finished work changes, and loses its banners when all are turned off', () => {
    expect(routesNow(saved, { notifications: true, alertBanners: false })).toEqual({ 'needs-you': ['banners'], finished: [], stuck: ['banners', 'c1'], merged: ['c1'] });
    expect(routesNow(saved, { notifications: false, alertBanners: true })).toEqual({ 'needs-you': [], finished: [], stuck: ['c1'], merged: ['c1'] });
  });

  it('changes no switch as it is set', () => {
    const next = withRoute('merged', ['banners'], undefined, { notifications: true, alertBanners: false });
    expect(next.beside).toEqual({ notifications: true, alertBanners: false });
    expect(next.routes).toEqual({ 'needs-you': ['banners'], finished: [], stuck: [], merged: ['banners'] });
  });
});

/** London is the zone these read in: GMT in December, and an hour ahead from 29 March 2026 to 25 October. */
describe('quiet hours', () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'Europe/London';
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const night: QuietHours = { on: true, from: '22:00', until: '08:00', days: 'every-day' };
  const at = (local: string) => new Date(local);
  const until = (hours: QuietHours, local: string) => quietUntil(hours, at(local))?.getTime();

  it('are none while off, and none when they start and end at the same time', () => {
    expect(until({ ...night, on: false }, '2026-12-23T23:00')).toBeUndefined();
    expect(until({ ...night, until: '22:00' }, '2026-12-23T23:00')).toBeUndefined();
  });

  it('run over midnight, from their first minute to their last', () => {
    expect(until(night, '2026-12-23T21:59')).toBeUndefined();
    expect(until(night, '2026-12-23T22:00')).toBe(at('2026-12-24T08:00').getTime());
    expect(until(night, '2026-12-24T03:00')).toBe(at('2026-12-24T08:00').getTime());
    expect(until(night, '2026-12-24T07:59')).toBe(at('2026-12-24T08:00').getTime());
    expect(until(night, '2026-12-24T08:00')).toBeUndefined();
  });

  it('run within a day', () => {
    const lunch: QuietHours = { ...night, from: '12:00', until: '13:30' };
    expect(until(lunch, '2026-12-23T12:45')).toBe(at('2026-12-23T13:30').getTime());
    expect(until(lunch, '2026-12-23T13:30')).toBeUndefined();
  });

  it('belong to the day they start on: a weekday night runs into Saturday, and Sunday night has none', () => {
    const weekdays: QuietHours = { ...night, days: 'weekdays' };
    // Friday the 18th, into Saturday.
    expect(until(weekdays, '2026-12-19T02:00')).toBe(at('2026-12-19T08:00').getTime());
    expect(until(weekdays, '2026-12-19T23:00')).toBeUndefined();
    expect(until(weekdays, '2026-12-20T23:00')).toBeUndefined();
    expect(until(weekdays, '2026-12-21T02:00')).toBeUndefined();
    expect(until(weekdays, '2026-12-21T22:30')).toBe(at('2026-12-22T08:00').getTime());
    const weekends: QuietHours = { ...night, days: 'weekends' };
    expect(until(weekends, '2026-12-18T23:00')).toBeUndefined();
    expect(until(weekends, '2026-12-21T02:00')).toBe(at('2026-12-21T08:00').getTime());
  });

  it('last until the clock says so where the clocks change, whichever way', () => {
    // An hour shorter on 29 March 2026: 08:00 is 07:00 UTC, one hour ahead.
    expect(until(night, '2026-03-28T23:00Z')).toBe(Date.parse('2026-03-29T07:00Z'));
    // An hour longer on 25 October 2026.
    expect(until(night, '2026-10-24T22:00Z')).toBe(Date.parse('2026-10-25T08:00Z'));
    // Until a time the clocks go through twice: the first of the two, and not quiet again at the second.
    const late: QuietHours = { ...night, until: '01:30' };
    expect(until(late, '2026-10-24T23:00Z')).toBe(Date.parse('2026-10-25T00:30Z'));
    expect(until(late, '2026-10-25T01:15Z')).toBeUndefined();
  });
});
