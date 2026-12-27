// Where each event's notifications go, and when quiet hours end. Pure: `notices.ts` reads and writes the settings.
import { BANNERS_CHANNEL, NOTICE_EVENTS, QUIET_DAYS, type DaemonSettings, type NoticeEvent, type NoticeRoute, type QuietDays, type QuietHours } from '../protocol.ts';

/** The two switches that had banners before events had routes, which an older app or daemon still uses. */
export type BannerSwitches = Pick<DaemonSettings, 'notifications' | 'alertBanners'>;

/** The channels each event goes to, by id. */
export type NoticeRoutes = Record<NoticeEvent, readonly string[]>;

const eachEvent = <T>(of: (event: NoticeEvent) => T) => Object.fromEntries(NOTICE_EVENTS.map((event) => [event, of(event)])) as Record<NoticeEvent, T>;

/** Whether one of the two switches is for the event's banners. The others go nowhere until the user sends them somewhere. */
const hasSwitch = (event: NoticeEvent) => event === 'needs-you' || event === 'finished';

/** The routes as they are kept, with the switches written beside them: other switches now mean one was changed since. */
export interface SavedRoutes {
  /** An event that was added since they were saved isn't there: it goes nowhere. */
  routes: Partial<NoticeRoutes>;
  /** The events whose routes the user set, not only the switches. */
  set: readonly NoticeEvent[];
  beside: BannerSwitches;
}

/** The routes the switches alone make: `notifications` is for every banner, `alertBanners` for finished work's. */
export function routesFromSwitches({ notifications, alertBanners }: BannerSwitches): NoticeRoutes {
  return { ...eachEvent(() => []), 'needs-you': notifications ? [BANNERS_CHANNEL] : [], finished: notifications && alertBanners ? [BANNERS_CHANNEL] : [] };
}

/** The saved routes while they count: until a switch is changed after them. */
export const stillSaved = (saved: SavedRoutes | undefined, { notifications, alertBanners }: BannerSwitches): SavedRoutes | undefined =>
  saved?.beside.notifications === notifications && saved.beside.alertBanners === alertBanners ? saved : undefined;

/** Where each event goes now: as saved, but its banners by the switches when they aren't those saved with it. */
export function routesNow(saved: SavedRoutes | undefined, switches: BannerSwitches): NoticeRoutes {
  const still = stillSaved(saved, switches);
  if (still !== undefined) return eachEvent((event) => still.routes[event] ?? []);
  const bySwitch = routesFromSwitches(switches);
  // Whoever turned `notifications` off since turned off every banner, those of events with no switch of their own too.
  const turnedOff = saved?.beside.notifications === true && !switches.notifications;
  return eachEvent((event) => {
    const to = saved?.routes[event] ?? [];
    return hasSwitch(event) || turnedOff ? [...bySwitch[event], ...to.filter((id) => id !== BANNERS_CHANNEL)] : to;
  });
}

/**
 * What to save as the user sends `event` to `channels`: its own switch, if it has one, goes with it, and any other stays as it was.
 * Every other event keeps where it goes, and unless the user set that, gets the banners the switches now give it: turning
 * Needs you on brings finished work's back, and turning it off leaves them. Finished work alone going to banners is
 * more than the switches can say.
 */
export function withRoute(event: NoticeEvent, channels: readonly string[], saved: SavedRoutes | undefined, switches: BannerSwitches): SavedRoutes {
  const banners = channels.includes(BANNERS_CHANNEL);
  const beside: BannerSwitches = {
    notifications: event === 'needs-you' ? banners : switches.notifications,
    alertBanners: event === 'finished' ? banners : switches.alertBanners,
  };
  const already = stillSaved(saved, switches)?.set ?? [];
  const now = routesNow(saved, switches);
  const bySwitch = routesFromSwitches(beside);
  const route = (each: NoticeEvent) => {
    if (each === event) return channels;
    return already.includes(each) ? now[each] : [...new Set([...bySwitch[each], ...now[each]])];
  };
  return { routes: eachEvent(route), set: [...new Set([...already, event])], beside };
}

/** What to save so that the channel, not the banners', is sent just these events: nothing else of the routes or switches changes. */
export function withChannel(channelId: string, events: readonly NoticeEvent[], saved: SavedRoutes | undefined, switches: BannerSwitches): SavedRoutes {
  const now = routesNow(saved, switches);
  const route = (event: NoticeEvent) => [...now[event].filter((id) => id !== channelId), ...(events.includes(event) ? [channelId] : [])];
  const { notifications, alertBanners } = switches;
  return { routes: eachEvent(route), set: stillSaved(saved, switches)?.set ?? [], beside: { notifications, alertBanners } };
}

/** What each event does in quiet hours until the user says otherwise. */
export const DEFAULT_IN_QUIET_HOURS: Record<NoticeEvent, NoticeRoute['inQuietHours']> = { 'needs-you': 'send', finished: 'wait', stuck: 'wait', merged: 'wait' };

export const DEFAULT_QUIET_HOURS: QuietHours = { on: false, from: '22:00', until: '08:00', days: 'every-day' };

const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isTimeOfDay = (value: unknown): value is string => typeof value === 'string' && TIME_OF_DAY.test(value);
export const isQuietDays = (value: unknown): value is QuietDays => QUIET_DAYS.includes(value as QuietDays);
export const isNoticeEvent = (value: unknown): value is NoticeEvent => NOTICE_EVENTS.includes(value as NoticeEvent);

/** `time` ("22:00") on the day `days` after `date`'s, in local time. */
function timeOn(date: Date, days: number, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, hours, minutes);
}

const startsOn = (days: QuietDays, date: Date): boolean => {
  const weekend = date.getDay() === 0 || date.getDay() === 6;
  return days === 'every-day' || (days === 'weekends') === weekend;
};

/** When the quiet hours that `now` is in end; undefined outside them. */
export function quietUntil({ on, from, until, days }: QuietHours, now: Date): Date | undefined {
  if (!on || from === until) return undefined;
  // Those that began today, or yesterday and run over midnight.
  for (const day of [0, -1]) {
    const start = timeOn(now, day, from);
    const end = timeOn(now, until > from ? day : day + 1, until);
    if (start <= now && now < end && startsOn(days, start)) return end;
  }
  return undefined;
}
