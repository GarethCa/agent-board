import { describe, expect, it } from 'vitest';
import { UNLESS_OWN_NETWORK, type NoticeChannel } from '@agent-board/daemon/protocol';
import { asksForOwnNetwork, formProblem, freeName, isPlainHttp } from './channel-draft';
import { awaitsTopic, isOwnNetwork, NEW_NTFY, newNtfy, ntfyChange, savedDraft, withReadTopic } from './ntfy-draft';

const saved = { ntfy: { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true, topic: 'my-topic' } };
const home = { ntfy: { server: 'http://nas.local', ownNetwork: true, tokenSaved: true, topic: 'my-topic' } };

describe('a new channel', () => {
  it('is what was typed, with a token only if there is one', () => {
    expect(newNtfy({ ...NEW_NTFY, topic: ' my-topic ' }, '')).toEqual({ kind: 'ntfy', server: 'https://ntfy.sh', topic: 'my-topic' });
    expect(newNtfy({ ...NEW_NTFY, topic: 'my-topic' }, 'fake-token')).toMatchObject({ token: 'fake-token' });
  });

  it('is on the user’s own network only while its host is the one ticked', () => {
    const ticked = { ...NEW_NTFY, server: 'http://nas.local', topic: 'my-topic', ownHost: 'nas.local' };
    expect(newNtfy(ticked, '')).toMatchObject({ ownNetwork: true });
    expect(isOwnNetwork({ ...ticked, server: 'http://other.local' })).toBe(false);
  });
});

it('names a new channel with the first number no other has', () => {
  expect(freeName([{ name: 'Banners' }], 'ntfy')).toBe('ntfy');
  expect(freeName([{ name: 'ntfy' }, { name: 'Work' }], 'ntfy')).toBe('ntfy 2');
  expect(freeName([{ name: 'ntfy' }, { name: 'Ntfy 2' }], 'ntfy')).toBe('ntfy 3');
  expect(freeName([{ name: 'ntfy' }, { name: 'ntfy 3' }], 'ntfy')).toBe('ntfy 2');
  expect(freeName([{ name: 'webhook' }], 'Webhook')).toBe('Webhook 2');
});

describe('a saved topic that was not read as the form opened', () => {
  const ntfy = { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true };
  const opened: NoticeChannel = { id: 'phone', kind: 'ntfy', name: 'ntfy', state: 'ok', reason: null, lastSentAt: null, nextTryAt: null, waiting: [], ntfy, revision: 'first' };
  const read = { ...opened, ntfy: { ...ntfy, topic: 'my-topic' } };

  it('is taken once read, but not from a channel changed since, as the form’s own save does', () => {
    expect(withReadTopic(opened, [opened])).toBe(opened);
    expect(withReadTopic(opened, [read])).toBe(read);
    expect(withReadTopic(opened, [{ ...read, revision: 'second' }])).toBe(opened);
    expect(withReadTopic(opened, [])).toBe(opened);
  });

  it('is waited for, unless the keychain was found to be without it', () => {
    expect(awaitsTopic(opened)).toBe(true);
    expect(awaitsTopic({ ...opened, state: 'refused', reason: 'refused' })).toBe(true);
    expect(awaitsTopic({ ...opened, state: 'refused', reason: 'no-secret' })).toBe(false);
    expect(awaitsTopic(read)).toBe(false);
  });
});

describe('a change', () => {
  /** Sent with a typed token or topic, so neither goes to a server the channel was moved to while its form was open. */
  const shown = { server: 'https://ntfy.sh', topic: 'my-topic', ownNetwork: false };

  it('is only what differs, and keeps the token', () => {
    expect(ntfyChange(savedDraft(saved), saved, undefined)).toEqual({});
    expect(ntfyChange({ ...savedDraft(saved), topic: 'another' }, saved, undefined)).toEqual({ ...shown, topic: 'another' });
  });

  it('replaces the token or removes it, and an empty one replaces nothing', () => {
    expect(ntfyChange(savedDraft(saved), saved, 'fake-token')).toEqual({ ...shown, token: 'fake-token' });
    expect(ntfyChange(savedDraft(saved), saved, null)).toEqual({ token: null });
    expect(ntfyChange(savedDraft(saved), saved, '')).toEqual({});
  });

  it('leaves out a saved topic the keychain has not given, unless another is typed', () => {
    const unread = { ntfy: { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true } };
    expect(ntfyChange(savedDraft(unread), unread, 'fake-token')).toEqual({ server: 'https://ntfy.sh', ownNetwork: false, token: 'fake-token' });
    expect(ntfyChange({ ...savedDraft(unread), topic: 'my-topic' }, unread, undefined)).toEqual(shown);
  });

  it('to another server gives the topic again, and never carries the saved token or tick along', () => {
    const moved = { ...savedDraft(home), server: 'https://ntfy.sh' };
    expect(ntfyChange(moved, home, '')).toEqual({ server: 'https://ntfy.sh', topic: 'my-topic', token: null, ownNetwork: false });
  });

  it('sends an address with a path, for the daemon to refuse', () => {
    expect(ntfyChange({ ...savedDraft(saved), server: 'https://ntfy.sh/my-topic' }, saved, undefined)).toEqual({ server: 'https://ntfy.sh/my-topic' });
    expect(ntfyChange({ ...savedDraft(saved), server: 'https://ntfy.sh/' }, saved, undefined)).toEqual({});
  });
});

it('knows an address that can be read on the way', () => {
  expect(isPlainHttp('http://nas.local')).toBe(true);
  expect(isPlainHttp('https://ntfy.sh')).toBe(false);
  expect(isPlainHttp('nas')).toBe(false);
});

it('offers the tick when the daemon asks for it, and says its messages as sentences', () => {
  const asked = `server must be an https address on the internet, ${UNLESS_OWN_NETWORK}`;
  expect(asksForOwnNetwork(asked)).toBe(true);
  expect(formProblem(asked)).toBe('The server must be an https address on the internet, unless it is on your own network.');
  expect(asksForOwnNetwork('topic must be a string')).toBe(false);
});
