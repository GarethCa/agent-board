// What the "Tell me when" and "Quiet hours" sections say of where events go. Pure.
import { BANNERS_CHANNEL, type NoticeChannel, type NoticeEvent, type NoticeRoute, type QuietDays, type QuietHours } from '@agent-board/daemon/protocol';
import { EVENT_NAMES } from './channel-words';

export const EVENT_NOTES: Record<NoticeEvent, string> = {
  'needs-you': 'A question, a plan, a permission prompt or a flag',
  finished: 'An agent says a task is done',
  stuck: 'An agent or a flow step stops moving',
  merged: 'An agent’s pull request merges',
};

/** The events the daemon says it can tell of that this page has words for: a newer daemon's others are left out. */
export const knownEvents = (events: readonly NoticeRoute[]): NoticeRoute[] => events.filter(({ event }) => Object.hasOwn(EVENT_NAMES, event));

export interface RouteChip {
  id: string;
  label: string;
  /** Its channel is not sending. */
  warning: boolean;
}

/** Where an event goes, a chip for each channel in the list's order; none when it goes nowhere. */
export const routeChips = (route: NoticeRoute, channels: readonly NoticeChannel[]): RouteChip[] =>
  channels
    .filter(({ id }) => route.channels.includes(id))
    .map(({ id, name, state }) => ({ id, label: id === BANNERS_CHANNEL ? 'Banners' : name, warning: state === 'refused' }));

/** An event's channels with one ticked or unticked. */
export const withChannel = (channels: readonly string[], channelId: string, ticked: boolean): string[] =>
  ticked ? [...channels.filter((id) => id !== channelId), channelId] : channels.filter((id) => id !== channelId);

export const QUIET_DAY_NAMES: Record<QuietDays, string> = { 'every-day': 'Every day', weekdays: 'Weekdays', weekends: 'Weekends' };

/** The line under quiet hours. */
export function quietNote({ on, from, until }: QuietHours): string {
  if (!on) return 'Hold events overnight. What waits goes out when they end.';
  if (from === until) return 'They start and end at the same time, so nothing waits.';
  return 'Each event above says whether it waits.';
}
