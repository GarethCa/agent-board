// What is typed in the ntfy form, as the calls that test, add or change a channel. Pure. The access token is never part
// of the draft: it is read from its input as a call is made, and goes with it.
import type { NewNtfyChannel, NoticeChannel, NoticeChannelChange } from '@agent-board/daemon/protocol';
import { hostOf, parsedUrl } from './channel-draft';

export interface NtfyDraft {
  server: string;
  topic: string;
  /** The host ticked as on the user's own network: the tick goes with the host, so another one is not ticked. */
  ownHost: string | undefined;
}

export const NEW_NTFY: NtfyDraft = { server: 'https://ntfy.sh', topic: '', ownHost: undefined };

type Saved = Pick<NoticeChannel, 'ntfy'>;

export const isOwnNetwork = ({ server, ownHost }: NtfyDraft): boolean => ownHost !== undefined && hostOf(server) === ownHost;

export function savedDraft({ ntfy }: Saved): NtfyDraft {
  if (ntfy === undefined) return NEW_NTFY;
  return { server: ntfy.server, topic: ntfy.topic ?? '', ownHost: ntfy.ownNetwork ? hostOf(ntfy.server) : undefined };
}

/**
 * The channel a form is open on, once its topic was read: only as it was when the form opened. Of one changed since, by
 * the form's own save too, the form keeps what it has.
 */
export const withReadTopic = (opened: NoticeChannel, read: readonly NoticeChannel[]): NoticeChannel =>
  read.find(({ id, revision, ntfy }) => id === opened.id && revision === opened.revision && ntfy?.topic !== undefined) ?? opened;

/** Whether a saved topic is only slow to come, and is kept if none is typed: not one the keychain was found to be without. */
export const awaitsTopic = ({ ntfy, state, reason }: Pick<NoticeChannel, 'ntfy' | 'state' | 'reason'>): boolean =>
  ntfy !== undefined && ntfy.topic === undefined && !(state === 'refused' && reason === 'no-secret');

/** Whether the draft sends somewhere else than saved: its token is then asked for again, never sent on to the new server. */
export const isAnotherServer = (draft: NtfyDraft, saved: Saved): boolean =>
  parsedUrl(draft.server)?.origin !== parsedUrl(saved.ntfy?.server ?? '')?.origin;

export function newNtfy(draft: NtfyDraft, token: string): NewNtfyChannel {
  return {
    kind: 'ntfy',
    server: draft.server.trim(),
    topic: draft.topic.trim(),
    ...(token !== '' && { token }),
    ...(isOwnNetwork(draft) && { ownNetwork: true }),
  };
}

/**
 * Only what differs from the saved channel, but a typed token or topic always goes with the server and tick shown beside
 * it: left out, the daemon would use the channel's as they are now, which another client may have changed since the form
 * opened. A topic left empty that the keychain has not given is left out, and so stays as saved. `token`: what was typed, null to remove the saved one, undefined to keep it.
 */
export function ntfyChange(draft: NtfyDraft, saved: Saved, token: string | null | undefined): NoticeChannelChange {
  const before = savedDraft(saved);
  const moved = isAnotherServer(draft, saved);
  const own = isOwnNetwork(draft);
  const newToken = token === '' ? undefined : token;
  const server = draft.server.trim();
  const topic = draft.topic.trim();
  const unread = topic === '' && saved.ntfy?.topic === undefined;
  const whole = moved || typeof newToken === 'string' || topic !== before.topic;
  return {
    // Sent however it differs, for the daemon to refuse an address with more in it than a server.
    ...((whole || server.replace(/\/$/, '') !== before.server) && { server }),
    ...(whole && !unread && { topic }),
    ...(newToken !== undefined ? { token: newToken } : moved && saved.ntfy?.tokenSaved ? { token: null } : {}),
    ...((whole || own !== isOwnNetwork(before)) && { ownNetwork: own }),
  };
}
