// What the forms of an ntfy channel and a webhook share of what is typed in them. Pure.
import { UNLESS_OWN_NETWORK, type NoticeChannel } from '@agent-board/daemon/protocol';

/** The name a new channel gets, for it to be told from another: "ntfy", then "ntfy 2", or the first number free. */
export function freeName(channels: readonly Pick<NoticeChannel, 'name'>[], base: string): string {
  const taken = new Set(channels.map(({ name }) => name.toLowerCase()));
  let name = base;
  for (let count = 2; taken.has(name.toLowerCase()); count += 1) name = `${base} ${count}`;
  return name;
}

export const parsedUrl = (address: string): URL | undefined => (URL.canParse(address.trim()) ? new URL(address.trim()) : undefined);

export const hostOf = (address: string): string | undefined => parsedUrl(address)?.hostname || undefined;

/** Whether what is sent to the address can be read on the way. */
export const isPlainHttp = (address: string): boolean => parsedUrl(address)?.protocol === 'http:';

/** Whether the daemon refused an address for want of the own-network tick, which is when the form offers it. */
export const asksForOwnNetwork = (message: string): boolean => message.includes(UNLESS_OWN_NETWORK);

const FIELD_NAMES: Record<string, string> = { server: 'The server', topic: 'The topic', token: 'The access token', url: 'The address', name: 'The name' };

/** The daemon's message about a field, as a sentence of the form's. */
export const formProblem = (message: string): string => {
  const sentence = message.replace(/^\w+/, (field) => FIELD_NAMES[field] ?? field);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
};
