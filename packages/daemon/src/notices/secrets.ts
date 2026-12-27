// The channels' secrets, in the system keychain: one item for each, with all of what a channel must not show. A changed
// secret is another one, under a key of its own, so none is ever written over. The database, the log and an error never
// hold any of it.
import type { CredentialStore } from '@agent-board/tracker';
import { keyedQueue } from '../keyed-queue.ts';

/** The most a channel's secret may be, in bytes. */
const MAX_BYTES = 2048;

/** How long a caller waits for the keychain, which may be asking the user for its password. */
const ANSWER_MS = 5000;

/** What the keychain files a secret under. */
const account = (key: string) => `notice-${key}`;

// The keychain takes only a token's characters, so a secret is kept as base64.
const encode = (secret: string) => Buffer.from(secret, 'utf8').toString('base64');
const decode = (kept: string) => Buffer.from(kept, 'base64').toString('utf8');

/** The keychain gave no answer, or an error. Its message is always one of ours, never the keychain's. */
export class KeychainError extends Error {
  override name = 'KeychainError';
}

/** A secret longer than a channel may have. */
export class SecretTooLongError extends Error {
  override name = 'SecretTooLongError';
}

export interface ChannelSecrets {
  /** The secret, if it was read or put since the daemon started. */
  held(key: string): string | undefined;
  /** The secret, from memory or else the keychain; undefined if the keychain has none. Rejects with a `KeychainError` if it doesn't say. */
  read(key: string): Promise<string | undefined>;
  /** Keeps a secret under a new key. If it rejects, none is kept, even if the keychain takes it later. */
  put(key: string, secret: string): Promise<void>;
  /** Deletes the secret. False if the keychain didn't say it has: it may do so later. */
  forget(key: string): Promise<boolean>;
}

export function createChannelSecrets({ credentials, log, timeoutMs = ANSWER_MS }: { credentials: CredentialStore; log: (line: string) => void; timeoutMs?: number }): ChannelSecrets {
  const held = new Map<string, string>();
  const reading = new Map<string, Promise<string | undefined>>();
  // One call at a time per key, so an older one never lands over a newer.
  const queue = keyedQueue();

  /** Runs `task` in the key's turn. Its caller waits only so long; `late` tells the task its caller has gone. */
  const inTurn = <T>(key: string, task: (late: () => boolean) => Promise<T>): Promise<T> => {
    let gone = false;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        gone = true;
        reject(new KeychainError('the keychain did not answer'));
      }, timeoutMs);
      queue(key, () => task(() => gone)).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          reject(new KeychainError('the keychain gave an error'));
        },
      );
    });
  };

  const fetched = async (key: string): Promise<string | undefined> => {
    if (held.has(key)) return held.get(key);
    const kept = await credentials.get(account(key));
    if (kept === undefined) return undefined;
    held.set(key, decode(kept));
    return held.get(key);
  };

  return {
    held: (key) => held.get(key),
    read(key) {
      const known = held.get(key);
      if (known !== undefined) return Promise.resolve(known);
      const under = reading.get(key);
      if (under !== undefined) return under;
      // A read answered late is kept for the next time.
      const read = inTurn(key, () => fetched(key)).finally(() => reading.delete(key));
      reading.set(key, read);
      return read;
    },
    async put(key, secret) {
      if (Buffer.byteLength(secret, 'utf8') > MAX_BYTES) throw new SecretTooLongError('the secret is too long');
      await inTurn(key, async (late) => {
        if (late()) return;
        await credentials.set(account(key), encode(secret));
        if (late()) await credentials.delete(account(key));
        else held.set(key, secret);
      });
    },
    async forget(key) {
      held.delete(key);
      try {
        await inTurn(key, async () => {
          held.delete(key);
          await credentials.delete(account(key));
        });
        return true;
      } catch (error) {
        log(`a removed or changed notification channel's old secret may still be in the keychain: ${(error as Error).message}`);
        return false;
      }
    },
  };
}
