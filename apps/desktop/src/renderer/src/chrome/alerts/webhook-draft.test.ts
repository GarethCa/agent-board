import { describe, expect, it } from 'vitest';
import { formProblem } from './channel-draft';
import { formatOf, newWebhook, sendsTo, webhookChange } from './webhook-draft';

const ADDRESS = 'https://hooks.slack.com/services/T0/B0/x';

it.each([
  [` ${ADDRESS} `, 'slack'],
  ['https://hooks.slack-gov.com/services/T0/B0/x', 'slack'],
  ['https://discord.com/api/webhooks/1/x', 'discord'],
  ['https://discordapp.com/api/webhooks/1/x', 'discord'],
  ['https://ptb.discord.com/api/webhooks/1/x', 'discord'],
  ['https://discord.com/channels/1', undefined],
  ['https://hooks.slack.com.evil.example/x', undefined],
  ['https://notdiscord.com/api/webhooks/1/x', undefined],
  ['https://example.com/hook', undefined],
  ['hooks.slack.com', undefined],
])('tells from %j that it is %s', (address, format) => {
  expect(formatOf(address)).toBe(format);
});

describe('the format shown once an address is typed', () => {
  const OTHER = 'https://example.com/hook';
  const DISCORD = 'https://discord.com/api/webhooks/1/x';

  it('is plain JSON for a new webhook’s that is neither Slack’s nor Discord’s, then Slack’s for its own', () => {
    const first = sendsTo(OTHER, 'slack', 'start');
    expect(first).toBe('json');
    expect(sendsTo(ADDRESS, first, 'start')).toBe('slack');
  });

  it.each(['', 'https://', 'example.com/hook'])('stays while %j is no whole address', (address) => {
    expect(sendsTo(address, 'slack', 'start')).toBe('slack');
  });

  it.each([OTHER, ADDRESS, DISCORD])('stays as it was pressed by hand, whatever is typed (%s)', (address) => {
    expect(sendsTo(address, 'json', 'pressed')).toBe('json');
    expect(sendsTo(address, 'slack', 'pressed')).toBe('slack');
  });

  it('stays a saved channel’s as its address is replaced, unless the new one is Slack’s or Discord’s', () => {
    expect(sendsTo(OTHER, 'slack', 'saved')).toBe('slack');
    expect(sendsTo(DISCORD, 'slack', 'saved')).toBe('discord');
  });
});

it('is, as a new channel, what was typed, called by the free name if none was', () => {
  expect(newWebhook({ name: ' ', sends: 'slack' }, 'Webhook 2', ` ${ADDRESS} `, false)).toEqual({ kind: 'webhook', name: 'Webhook 2', url: ADDRESS, sends: 'slack' });
  expect(newWebhook({ name: 'Slack #builds', sends: 'json' }, 'Webhook', ADDRESS, true)).toMatchObject({ name: 'Slack #builds', ownNetwork: true });
});

describe('a change to a webhook', () => {
  const saved = { name: 'Builds', webhook: { sends: 'slack' as const, ownNetwork: false } };

  it('is only what differs while the saved address is kept', () => {
    expect(webhookChange({ name: 'Builds', sends: 'slack' }, saved, undefined, false)).toEqual({});
    expect(webhookChange({ name: '', sends: 'discord' }, saved, undefined, false)).toEqual({ sends: 'discord' });
    expect(webhookChange({ name: 'Work', sends: 'slack' }, saved, undefined, false)).toEqual({ name: 'Work' });
  });

  it('has the format and tick shown with a new address', () => {
    expect(webhookChange({ name: 'Builds', sends: 'slack' }, saved, ADDRESS, false)).toEqual({ url: ADDRESS, sends: 'slack', ownNetwork: false });
  });
});

it('says what is wrong with an address in the form’s words', () => {
  expect(formProblem('url is too long')).toBe('The address is too long.');
});
