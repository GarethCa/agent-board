import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Field, Input } from '../../ui';
import { freeName, hostOf, isPlainHttp } from './channel-draft';
import { ChannelForm, OwnNetworkTick, SavedSecret, useChannelForm, useSecretInput, type ChannelFormProps } from './ChannelForm';
import { awaitsTopic, isAnotherServer, isOwnNetwork, NEW_NTFY, newNtfy, ntfyChange, savedDraft, type NtfyDraft } from './ntfy-draft';

/**
 * The form of an ntfy channel, to add one or change one. What is typed can be tried before it is saved. The access token
 * is held by its input alone: read as a call is made, never kept in state, and gone with the form.
 */
export function NtfyForm(props: ChannelFormProps) {
  const { channel, channels } = props;
  const saved = channel?.ntfy;
  const [draft, setDraft] = useState<NtfyDraft>(() => (channel === undefined ? NEW_NTFY : savedDraft(channel)));
  /** What becomes of the saved token: kept, replaced by what is typed, or removed. */
  const [saving, setSaving] = useState<'keep' | 'replace' | 'remove'>(saved?.tokenSaved ? 'keep' : 'replace');

  // The saved topic can come after the form opened. It goes in its field unless something is typed there.
  const savedTopic = saved?.topic;
  useEffect(() => {
    if (savedTopic !== undefined) setDraft((current) => (current.topic === '' ? { ...current, topic: savedTopic } : current));
  }, [savedTopic]);

  const tokenRefused = channel?.state === 'refused' && channel.reason === 'refused';
  const moved = channel !== undefined && isAnotherServer(draft, channel);
  const keepsToken = saved?.tokenSaved === true && saving === 'keep' && !moved;
  const topicUnread = channel !== undefined && awaitsTopic(channel) && !moved;
  const host = hostOf(draft.server);
  const token = useSecretInput(!keepsToken);

  const form = useChannelForm(props, {
    host,
    ownHost: draft.ownHost,
    created: () => ({ ...newNtfy(draft, token.typed()), name: freeName(channels, 'ntfy') }),
    changes: () => ntfyChange(draft, channel ?? {}, saving === 'remove' && !moved && token.typed() === '' ? null : keepsToken ? undefined : token.typed()),
    taker: () => ({ ntfy: { tokenSaved: keepsToken || token.typed() !== '' } }),
  });
  const change = (next: Partial<NtfyDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    form.edited();
  };
  const takeToken = (next: 'replace' | 'remove') => {
    token.asked();
    setSaving(next);
    form.edited();
  };

  return (
    <ChannelForm form={form} of={props} kind="ntfy" sentWords={() => 'ntfy took the test. Check your phone.'} hint="Sends the names of the agent and its board, what happened, and one line from the agent.">
      <div className="alerts-pair">
        <Field label="Server">
          <Input size="sm" type="url" inputMode="url" required spellCheck={false} autoComplete="off" value={draft.server} onChange={(event) => change({ server: event.target.value })} />
        </Field>
        <Field label="Topic" hint={topicUnread ? 'Your keychain has not given the saved one yet. Leave this empty to keep it.' : undefined}>
          <Input
            size="sm"
            required={!topicUnread}
            spellCheck={false}
            autoComplete="off"
            autoFocus={!(tokenRefused && saved?.tokenSaved)}
            value={draft.topic}
            onChange={(event) => change({ topic: event.target.value })}
          />
        </Field>
      </div>
      <OwnNetworkTick form={form} host={host} plain={isPlainHttp(draft.server)} checked={isOwnNetwork(draft)} onChange={(ownHost) => change({ ownHost })} readable="Your topic and token" />
      {keepsToken ? (
        <SavedSecret label="Access token" trouble={tokenRefused ? 'The saved one was refused' : undefined} onReplace={() => takeToken('replace')} onRemove={() => takeToken('remove')} />
      ) : (
        <Field
          label={
            <>
              Access token <span className="alerts-optional">optional</span>
            </>
          }
          hint={
            saving === 'remove' && !moved
              ? 'The saved token goes when you save.'
              : moved && saved?.tokenSaved
                ? 'Another server needs its own token. The saved one is never sent to it.'
                : 'Goes to your keychain. Once saved it is never shown again.'
          }
        >
          <Input ref={token.input} size="sm" type="password" icon={<KeyRound aria-hidden />} spellCheck={false} autoComplete="off" onChange={form.edited} />
        </Field>
      )}
    </ChannelForm>
  );
}
