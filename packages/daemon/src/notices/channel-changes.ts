// The methods that add, change, test and remove a channel. Its secret goes to the keychain, the rest to the database, with
// a revision that each change replaces. The revision names the secret's keychain item, so a change that stops halfway
// leaves the channel as it was; by it the app also sees the change, and tells the user. An error is always in words of
// ours: never what was typed, nor what the keychain, the server or the network said.
import { randomUUID } from 'node:crypto';
import { keyedQueue } from '../keyed-queue.ts';
import { invalidParams, nameParam, oneOf, paramsObject, stringParam } from '../params.ts';
import { BANNERS_CHANNEL, NOTICE_EVENTS, RPC_ERROR, type DaemonMethods, type NoticeChannel, type NoticeEvent, type NoticesView } from '../protocol.ts';
import { RpcMethodError, type RpcHandlers } from '../rpc.ts';
import type { KeptChannel, OutsideKind, OutsideKinds } from './outside.ts';
import { isNoticeEvent } from './routes.ts';
import { KeychainError, SecretTooLongError, type ChannelSecrets } from './secrets.ts';
import type { ChannelRow, NoticeStore } from './store.ts';

export type ChannelChangeMethods = Pick<DaemonMethods, 'notices.addChannel' | 'notices.updateChannel' | 'notices.removeChannel' | 'notices.test'>;

interface ChannelChangesOptions {
  store: NoticeStore;
  secrets: ChannelSecrets;
  kinds: OutsideKinds;
  /** Runs database writes that all happen, or none. */
  transaction(run: () => void): void;
  /** Sends the channel just these events. */
  setEvents(channelId: string, events: readonly NoticeEvent[]): void;
  /** The events the channel is sent now. */
  eventsOf(channelId: string): NoticeEvent[];
  /** Called once a channel is as it was changed to, to send to it so. */
  restart(channelId: string): void;
  /** Called before a channel goes. */
  forget(channelId: string): void;
  /** Called after a change: what waits is judged again, and the clients are told. */
  resettled(): NoticesView;
}

const nameOf = (fields: Record<string, unknown>, { defaultName }: OutsideKind, now = defaultName) => (fields.name === undefined ? now : nameParam(fields, 'name') || defaultName);

function eventsParam(value: unknown): NoticeEvent[] {
  if (!Array.isArray(value) || !value.every(isNoticeEvent)) throw invalidParams(`events must be a list of ${NOTICE_EVENTS.join(', ')}`);
  return [...new Set(value)];
}

/** Which events a change names, and whether the channel is to be sent each. */
function eventTicksParam(value: unknown): Partial<Record<NoticeEvent, boolean>> {
  if (value === undefined) return {};
  const ticks = paramsObject(value);
  for (const [event, sent] of Object.entries(ticks)) if (!isNoticeEvent(event) || typeof sent !== 'boolean') throw invalidParams(`events must say true or false for ${NOTICE_EVENTS.join(', ')}`);
  return ticks;
}

/** What the database keeps of a channel: its settings, none of them secret, and the revision the secret is kept under. */
type SavedConfig = { revision: string };

/** What a channel's secret is kept under, as it is at this revision. */
const secretKey = (id: string, config: unknown) => `${id}-${(config as SavedConfig).revision}`;

/** A channel the user added. */
type OwnChannel = ChannelRow & { kind: keyof OutsideKinds };

export function createChannelChanges({ store, secrets, kinds, transaction, setEvents, eventsOf, restart, forget, resettled }: ChannelChangesOptions) {
  // One change of a channel at a time.
  const inTurn = keyedQueue();
  const closing = new AbortController();

  /** A channel the user added; the banners are neither changed nor removed. */
  const ownChannel = (channelId: string): OwnChannel => {
    const channel = store.channel(channelId);
    if (channel === undefined) throw invalidParams(`there is no channel ${channelId}`);
    if (channel.kind === 'banners') throw invalidParams('the banners can’t be changed or removed: choose which events they show instead');
    return { ...channel, kind: channel.kind };
  };

  const newChannel = (value: unknown) => {
    const fields = paramsObject(value);
    const kind = oneOf(fields, 'kind', Object.keys(kinds) as (keyof OutsideKinds)[]);
    return { kind, name: nameOf(fields, kinds[kind]), kept: kinds[kind].check(fields) };
  };

  /** What the user typed over what the channel was saved with. Rejects if the keychain doesn't say what that was. */
  const changed = async (fields: Record<string, unknown>, { id, kind, config }: OwnChannel): Promise<KeptChannel> =>
    kinds[kind].check(fields, { settings: config, secret: await secrets.read(secretKey(id, config)) });

  /** Turns the keychain's failure into an answer for the user. */
  const orNothingSaved = async <T>({ addressField }: OutsideKind, keychain: Promise<T>): Promise<T> => {
    try {
      return await keychain;
    } catch (error) {
      if (error instanceof SecretTooLongError) throw invalidParams(`${addressField} is too long`);
      if (error instanceof KeychainError) throw new RpcMethodError(RPC_ERROR.internal, `${error.message}, so nothing was saved`);
      throw error;
    }
  };

  /** Saves a channel's details: the secret first, so the database never names one that isn't there, then the rest by `write`. */
  const save = async (id: string, kind: OutsideKind, { settings, secret }: KeptChannel, write: (config: SavedConfig) => void): Promise<void> => {
    const config = { ...settings, revision: randomUUID() };
    const key = secretKey(id, config);
    await orNothingSaved(kind, secrets.put(key, secret));
    try {
      write(config);
    } catch (error) {
      await secrets.forget(key);
      throw error;
    }
  };

  const handlers: RpcHandlers<ChannelChangeMethods, unknown> = {
    'notices.addChannel': async (params) => {
      const fields = paramsObject(params);
      const { kind, name, kept } = newChannel(fields.channel);
      const events = eventsParam(fields.events);
      const id = randomUUID();
      await save(id, kinds[kind], kept, (config) =>
        transaction(() => {
          store.addChannel({ id, kind, name, config });
          setEvents(id, events);
        }),
      );
      return resettled();
    },
    'notices.updateChannel': (params) => {
      const fields = paramsObject(params);
      const { id } = ownChannel(stringParam(fields, 'channelId'));
      const ticks = eventTicksParam(fields.events);
      return inTurn(id, async () => {
        // As it is by its turn: it may have been changed, or removed, meanwhile.
        const channel = ownChannel(id);
        const kind = kinds[channel.kind];
        const name = nameOf(fields, kind, channel.name);
        const kept = await orNothingSaved(kind, changed(fields, channel));
        await save(id, kind, kept, (config) =>
          transaction(() => {
            store.setChannel(id, { name, config });
            if (Object.keys(ticks).length === 0) return;
            const now = eventsOf(id);
            setEvents(
              id,
              NOTICE_EVENTS.filter((event) => ticks[event] ?? now.includes(event)),
            );
          }),
        );
        restart(id);
        const view = resettled();
        await secrets.forget(secretKey(id, channel.config));
        return view;
      });
    },
    'notices.removeChannel': (params) => {
      const { id } = ownChannel(stringParam(paramsObject(params), 'channelId'));
      return inTurn(id, async () => {
        const { config } = ownChannel(id);
        forget(id);
        transaction(() => {
          setEvents(id, []);
          store.removeChannel(id);
        });
        const view = resettled();
        // It is gone for the user whatever the keychain does; a secret it may have left is logged.
        await secrets.forget(secretKey(id, config));
        return view;
      });
    },
    'notices.test': async (params) => {
      const fields = paramsObject(params);
      let kind: keyof OutsideKinds;
      let kept: KeptChannel;
      if (fields.channelId === undefined) {
        ({ kind, kept } = newChannel(fields.channel));
      } else {
        const channel = ownChannel(stringParam(fields, 'channelId'));
        kind = channel.kind;
        try {
          kept = await changed(fields, channel);
        } catch (error) {
          if (error instanceof KeychainError) return { sent: false, reason: 'no-secret' };
          throw error;
        }
      }
      const result = await kinds[kind].test(kept.secret, closing.signal);
      if (result.outcome === 'sent') return { sent: true };
      return { sent: false, reason: result.outcome === 'gone' ? 'failed' : result.reason };
    },
  };

  return {
    handlers,
    /** What the channel sends with that is secret. Until a change of it is saved, that is what it had before. */
    secretOf: ({ id, config }: ChannelRow): Promise<string | undefined> => (id === BANNERS_CHANNEL ? Promise.resolve(undefined) : secrets.read(secretKey(id, config))),
    /** Reads what the keychain has for a channel, if it isn't held yet, and calls `then` once it is. It may be slow, so nothing waits for it. */
    readAhead({ id, config }: ChannelRow, then: () => void): void {
      if (id === BANNERS_CHANNEL || secrets.held(secretKey(id, config)) !== undefined) return;
      void secrets.read(secretKey(id, config)).then(
        (secret) => secret !== undefined && then(),
        () => {},
      );
    },
    /** A channel's own settings for a view; its secrets that may be shown too if asked, once the keychain gave them. */
    settings({ id, kind, config }: ChannelRow, withSecrets: boolean): Pick<NoticeChannel, 'ntfy' | 'webhook' | 'revision'> {
      if (kind === 'banners') return {};
      return { ...kinds[kind].view(config, withSecrets ? secrets.held(secretKey(id, config)) : undefined), revision: (config as SavedConfig).revision };
    },
    /** Stops the tests under way. */
    close: () => closing.abort(),
  };
}
