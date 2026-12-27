import { describe, expect, it } from 'vitest';
import type { NoticeChannel, NoticeRoute, WaitingNotice } from '@agent-board/daemon/protocol';
import { addedNote, channelNote, leftNowhere, testSentWords, tickedAtFirst, troubleWords, whenWords } from './channel-words';

const now = new Date(2026, 11, 24, 14, 30);
const at = (day: number, hours: number, minutes: number) => new Date(2026, 11, day, hours, minutes).toISOString();
const waits = (when: string, heldUntil: string | null = null): WaitingNotice => ({ id: when, event: 'finished', title: 'Done', at: when, heldUntil });
const ntfy = (changed: Partial<NoticeChannel> = {}): NoticeChannel => ({
  id: 'phone',
  kind: 'ntfy',
  name: 'ntfy',
  ntfy: { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true },
  state: 'ok',
  reason: null,
  lastSentAt: null,
  nextTryAt: null,
  waiting: [],
  ...changed,
});
const events = (needsYou: string[], finished: string[]): NoticeRoute[] => [
  { event: 'needs-you', channels: needsYou, inQuietHours: 'send' },
  { event: 'finished', channels: finished, inQuietHours: 'wait' },
];
const both = events(['banners', 'phone'], ['banners']);

describe('the line under a channel', () => {
  it('says when it last sent, or that it has not yet', () => {
    expect(channelNote(ntfy(), both, now).text).toBe('Nothing sent yet');
    expect(channelNote(ntfy({ lastSentAt: at(24, 14, 2) }), both, now).text).toBe('Last sent 14:02');
    expect(channelNote(ntfy({ lastSentAt: at(23, 17, 40) }), both, now).text).toBe('Last sent yesterday 17:40');
    expect(channelNote(ntfy({ id: 'banners', kind: 'banners', name: 'banners', ntfy: undefined }), both, now).text).toBe('On');
  });

  it('says that no event goes to it', () => {
    expect(channelNote(ntfy({ lastSentAt: at(24, 14, 2) }), events(['banners'], []), now).text).toBe('Nothing is sent here');
  });

  it('counts down to the next try, which is no warning', () => {
    const trying = ntfy({ state: 'trying', reason: 'no-connection', nextTryAt: at(24, 14, 32), waiting: [waits(at(24, 14, 29))] });
    expect(channelNote(trying, both, now)).toEqual({ text: 'No connection. 1 waiting, next try in 2 min.', warning: false });
  });

  it('warns of one that needs the user, with what waits and since when', () => {
    const refused = ntfy({ state: 'refused', reason: 'refused', waiting: [waits(at(24, 14, 2)), waits(at(24, 14, 5)), waits(at(24, 14, 9))] });
    expect(channelNote(refused, both, now)).toEqual({ text: 'Refused the access token. 3 waiting since 14:02.', warning: true });
    expect(channelNote(ntfy({ state: 'refused', reason: 'not-found' }), both, now).text).toBe('Nothing at that address.');
  });

  it('says how long quiet hours hold what waits', () => {
    expect(channelNote(ntfy({ waiting: [waits(at(24, 14, 2), at(24, 18, 0))] }), both, now).text).toBe('1 waiting until 18:00');
  });
});

it('asks for a token where none was given', () => {
  expect(troubleWords('refused', { ntfy: { tokenSaved: false } })).toBe('The server asks for an access token');
});

it('dates what is older than yesterday', () => {
  expect(whenWords(at(3, 9, 15), now)).toBe('3 Dec 09:15');
});

it('names each event that removing a channel would send nowhere', () => {
  expect(leftNowhere(events(['banners', 'phone'], ['phone']), 'phone')).toEqual(['Finished work will not be sent anywhere.']);
  expect(leftNowhere(events(['banners', 'phone'], []), 'phone')).toEqual([]);
});

it('ticks the events that go somewhere now as a channel is added', () => {
  expect(tickedAtFirst(events(['banners'], []))).toEqual(['needs-you']);
  expect(tickedAtFirst(events(['a', 'b', 'c', 'd', 'e'], ['e']))).toEqual(['needs-you', 'finished']);
  expect(tickedAtFirst(events([], []))).toEqual([]);
});

describe('the note of a channel just added', () => {
  it('says when its test went out, if one did', () => {
    const now = new Date(2026, 11, 23, 14, 35);
    expect(addedNote(undefined, now)).toBe('Added.');
    expect(addedNote(new Date(2026, 11, 23, 14, 33).toISOString(), now)).toBe('Added. Test sent 14:33.');
  });
});

it('says who a webhook’s trouble is with, and never speaks of a token', () => {
  expect(troubleWords('not-found', { webhook: { sends: 'slack' } })).toBe('Slack says it is gone');
  expect(troubleWords('not-found', { webhook: { sends: 'json' } })).toBe('The server says it is gone');
  expect(troubleWords('refused', { webhook: { sends: 'discord' } })).toBe('Discord refused the address');
  expect(troubleWords('no-connection', { webhook: { sends: 'slack' } })).toBe('No connection');
  expect(testSentWords({ webhook: { sends: 'slack' } })).toBe('Test sent. Slack took it.');
});
