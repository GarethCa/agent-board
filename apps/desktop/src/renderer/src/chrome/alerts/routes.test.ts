import { describe, expect, it } from 'vitest';
import type { NoticeChannel, NoticeRoute, QuietHours } from '@agent-board/daemon/protocol';
import { knownEvents, quietNote, routeChips, withChannel } from './routes';

const channel = (id: string, name: string, state: NoticeChannel['state'] = 'ok'): NoticeChannel => ({
  id,
  kind: id === 'banners' ? 'banners' : 'ntfy',
  name,
  state,
  reason: state === 'ok' ? null : 'refused',
  lastSentAt: null,
  nextTryAt: null,
  waiting: [],
});
const CHANNELS = [channel('banners', 'Banners'), channel('n1', 'ntfy', 'refused'), channel('n2', 'Work')];
const EVENTS: NoticeRoute[] = [
  { event: 'needs-you', channels: ['n1', 'banners'], inQuietHours: 'send' },
  { event: 'finished', channels: [], inQuietHours: 'wait' },
];
const QUIET: QuietHours = { on: true, from: '22:00', until: '08:00', days: 'every-day' };

describe('where an event goes', () => {
  it('is a chip for each of its channels in the order they are listed, one that is not sending marked', () => {
    expect(routeChips(EVENTS[0]!, CHANNELS)).toEqual([
      { id: 'banners', label: 'Banners', warning: false },
      { id: 'n1', label: 'ntfy', warning: true },
    ]);
    expect(routeChips(EVENTS[1]!, CHANNELS)).toEqual([]);
  });

  it('gains and loses one channel at a time', () => {
    expect(withChannel(['banners'], 'n1', true)).toEqual(['banners', 'n1']);
    expect(withChannel(['banners', 'n1'], 'n1', true)).toEqual(['banners', 'n1']);
    expect(withChannel(['banners', 'n1'], 'banners', false)).toEqual(['n1']);
  });

  it('leaves out an event only a newer daemon knows', () => {
    const newer = { event: 'review-ready', channels: [], inQuietHours: 'send' } as unknown as NoticeRoute;
    expect(knownEvents([...EVENTS, newer])).toEqual(EVENTS);
  });
});

describe('the line under quiet hours', () => {
  it('says what they are for while off, and that nothing waits when they have no length', () => {
    expect(quietNote({ ...QUIET, on: false })).toBe('Hold events overnight. What waits goes out when they end.');
    expect(quietNote({ ...QUIET, until: '22:00' })).toBe('They start and end at the same time, so nothing waits.');
  });

  it('points to each event’s own choice', () => {
    expect(quietNote(QUIET)).toBe('Each event above says whether it waits.');
  });
});
