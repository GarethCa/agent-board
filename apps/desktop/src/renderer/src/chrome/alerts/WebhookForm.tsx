import { Fragment, useState } from 'react';
import { KeyRound } from 'lucide-react';
import type { WebhookFormat } from '@agent-board/daemon/protocol';
import { Field, Hint, Input, Segmented } from '../../ui';
import { freeName, hostOf, isPlainHttp } from './channel-draft';
import { TAKERS, troubleWords } from './channel-words';
import { ChannelForm, OwnNetworkTick, SavedSecret, useChannelForm, useSecretInput, type ChannelFormProps } from './ChannelForm';
import { newWebhook, sendsTo, webhookChange, type FormatFrom, type WebhookDraft } from './webhook-draft';

const FORMATS: readonly { id: WebhookFormat; label: string }[] = [
  { id: 'slack', label: 'Slack' },
  { id: 'discord', label: 'Discord' },
  { id: 'json', label: 'Plain JSON' },
];

/** What its address looks like, and what it is called if nothing is typed, by its format. */
const ADDRESSES: Record<WebhookFormat, string> = {
  slack: 'https://hooks.slack.com/services/…',
  discord: 'https://discord.com/api/webhooks/…',
  json: 'https://example.com/…',
};
const NAMES: Record<WebhookFormat, string> = { slack: 'Slack', discord: 'Discord', json: 'Webhook' };

const JSON_FIELDS = ['id', 'event', 'title', 'body', 'agent', 'board', 'url', 'happenedAt'];

const SENT = 'Sends the names of the agent and its board, what happened, and one line from the agent.';
const SENT_AS_JSON = (
  <>
    Sends the names of the agent and its board, what happened, one line from the agent, and a merged pull request’s address, as{' '}
    {JSON_FIELDS.map((field, index) => (
      <Fragment key={field}>
        {index > 0 && ', '}
        <code>{field}</code>
      </Fragment>
    ))}
    .
  </>
);

/**
 * The form of a webhook, to add one or change one. Its address is a secret, all of it: held by its input alone, read as a
 * call is made, and gone with the form. The form keeps only its host, for the own-network tick, and that it is plain http.
 */
export function WebhookForm(props: ChannelFormProps) {
  const { channel, channels } = props;
  const saved = channel?.webhook;
  const [draft, setDraft] = useState<WebhookDraft>({ name: channel?.name ?? '', sends: saved?.sends ?? 'slack' });
  const [formatFrom, setFormatFrom] = useState<FormatFrom>(channel === undefined ? 'start' : 'saved');
  const [at, setAt] = useState<{ host: string | undefined; plain: boolean }>({ host: undefined, plain: false });
  const [ownHost, setOwnHost] = useState<string>();
  // One the keychain has nothing for has no address to keep.
  const addressLost = channel?.state === 'refused' && channel.reason === 'no-secret';
  const [keepsAddress, setKeepsAddress] = useState(channel !== undefined && !addressLost);
  const address = useSecretInput(!keepsAddress);
  const ownNetwork = at.host !== undefined && ownHost === at.host;
  const name = channel?.name ?? freeName(channels, NAMES[draft.sends]);

  const form = useChannelForm(props, {
    host: at.host,
    ownHost: undefined,
    created: () => newWebhook(draft, name, address.typed(), ownNetwork),
    changes: () => webhookChange(draft, { name, webhook: saved }, keepsAddress ? undefined : address.typed(), ownNetwork),
    taker: () => ({ webhook: { sends: draft.sends } }),
  });
  const change = (next: Partial<WebhookDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    form.edited();
  };
  const addressTyped = (typed: string) => {
    setAt({ host: hostOf(typed), plain: isPlainHttp(typed) });
    change({ sends: sendsTo(typed, draft.sends, formatFrom) });
  };
  const formatPressed = (sends: WebhookFormat) => {
    setFormatFrom('pressed');
    change({ sends });
  };
  const ownNetworkTicked = (host: string | undefined) => {
    setOwnHost(host);
    form.edited();
  };
  const addressRefused = channel?.state === 'refused' && (channel.reason === 'not-found' || channel.reason === 'refused');

  return (
    <ChannelForm
      form={form}
      of={props}
      kind="webhook"
      sentWords={(seconds) => `${TAKERS[draft.sends]} took it in ${seconds.toFixed(1)} s.`}
      hint={draft.sends === 'json' ? SENT_AS_JSON : SENT}
    >
      <Field
        label={
          <>
            Name <span className="alerts-optional">optional</span>
          </>
        }
      >
        <Input size="sm" autoComplete="off" autoFocus={!addressRefused && !addressLost} placeholder={name} value={draft.name} onChange={(event) => change({ name: event.target.value })} />
      </Field>
      {keepsAddress ? (
        <SavedSecret
          label="Address"
          trouble={addressRefused ? troubleWords(channel.reason, channel) : undefined}
          onReplace={() => {
            address.asked();
            setKeepsAddress(false);
            form.edited();
          }}
        />
      ) : (
        <Field
          label="Address"
          hint={
            <>
              {at.host === undefined && (
                <>
                  Slack: Incoming Webhooks in your app’s settings. Discord: a webhook you make for a channel.
                  <br />
                </>
              )}
              Whoever has it can post there. It goes to your keychain and is never shown again.
            </>
          }
        >
          <Input
            ref={address.input}
            size="sm"
            type="password"
            required
            autoFocus={addressLost}
            placeholder={ADDRESSES[draft.sends]}
            icon={<KeyRound aria-hidden />}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => addressTyped(event.target.value)}
          />
        </Field>
      )}
      <OwnNetworkTick form={form} host={at.host} plain={at.plain} checked={ownNetwork} onChange={ownNetworkTicked} readable="The address and what is sent to it" />
      <div className="alerts-sends">
        <span className="ui-field-name">Sends</span>
        <Segmented aria-label="What it sends" options={FORMATS} value={draft.sends} onChange={formatPressed} />
      </div>
      <Hint>How the message is written. A Slack or Discord address picks it for you.</Hint>
    </ChannelForm>
  );
}
