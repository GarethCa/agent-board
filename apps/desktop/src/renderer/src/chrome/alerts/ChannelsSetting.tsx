import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, TriangleAlert } from 'lucide-react';
import { BANNERS_CHANNEL, type NoticeChannel, type NoticeRoute } from '@agent-board/daemon/protocol';
import { Button, Hint, Menu, Tag } from '../../ui';
import { BannersForm } from './BannersForm';
import { freeName } from './channel-draft';
import { addedNote, channelName, channelNote, testSentWords, troubleWords } from './channel-words';
import type { AddedChannel, ChannelFormProps } from './ChannelForm';
import { ChannelIcon } from './ChannelIcon';
import { NtfyForm } from './NtfyForm';
import { withReadTopic } from './ntfy-draft';
import { useNotices, useNow } from './use-notices';
import { WebhookForm } from './WebhookForm';

type OnError = (action: string) => (error: unknown) => void;

/** The kinds of channel that can be added, as the menu and a new one's row name them, and each one's form. */
const KINDS = {
  ntfy: { name: 'ntfy', hint: 'To your phone, through ntfy.sh or your own server', Form: NtfyForm },
  webhook: { name: 'Webhook', hint: 'To Slack, Discord or anything that takes a POST', Form: WebhookForm },
};
type AddedKind = keyof typeof KINDS;
const ADDED_KINDS = Object.keys(KINDS) as AddedKind[];

/** The one form open: a new channel's, or a saved one's with its topic, which only a read of its own gives. */
type OpenForm = { kind: 'new'; of: AddedKind } | { kind: 'saved'; channel: NoticeChannel };

/**
 * Settings › Alerts › Channels: every channel notifications go through, with its state, each with a test and its set-up,
 * where it is changed or removed; and adding one. One form is open at a time. `asked` is a channel whose form opens by
 * itself, the one a notification was about; `onAsked` says it was taken, so that it opens once. `bannersFound`: a search
 * found what is in the banners' set-up, which shows while no other form is open.
 */
export function ChannelsSetting({ asked, onAsked, bannersFound = false, onError }: { asked?: string | undefined; onAsked?: (() => void) | undefined; bannersFound?: boolean; onError: OnError }) {
  const notices = useNotices(onError);
  const now = useNow();
  const [form, setForm] = useState<OpenForm>();
  const add = useRef<HTMLButtonElement>(null);
  /** Set as a form closes, for the focus it held to go back to what opened it rather than be lost: a channel's button, or "Add a channel". */
  const [refocus, setRefocus] = useState<{ channelId?: string }>();

  useEffect(() => {
    if (refocus === undefined) return;
    setRefocus(undefined);
    const setUpButton = refocus.channelId === undefined ? null : document.getElementById(setUpId(refocus.channelId));
    (setUpButton ?? add.current)?.focus({ preventScroll: true });
  }, [refocus]);

  /** Set as a kind is picked from the menu, until the menu has closed. */
  const picked = useRef(false);
  const startAdding = (of: AddedKind) => {
    picked.current = true;
    setGone(false);
    setForm({ kind: 'new', of });
  };

  /** The channel asked for was removed since. */
  const [gone, setGone] = useState(false);
  const [added, setAdded] = useState<AddedChannel>();
  const close = (from: { channelId?: string }, next?: AddedChannel) => {
    setForm(undefined);
    setRefocus(from);
    setAdded(next);
  };

  // Where the new channel now shows, in what each event is sent to.
  useEffect(() => {
    if (added !== undefined) document.getElementById('settings-section-alerts-events')?.scrollIntoView({ block: 'start' });
  }, [added]);

  const setUp = useCallback(
    (channelId: string) =>
      void window.agentBoard.notices.get().then((read) => {
        const channel = read.channels.find(({ id }) => id === channelId);
        setGone(channel === undefined);
        if (channel !== undefined) setForm({ kind: 'saved', channel });
      }, onError('open the channel')),
    [onError],
  );
  useEffect(() => {
    if (asked === undefined) return;
    setUp(asked);
    onAsked?.();
  }, [asked, onAsked, setUp]);

  // A removed channel's row goes with its form and dialog, before the call that removed it ends: the form is closed here.
  const formGone = form?.kind === 'saved' && notices !== undefined && !notices.channels.some(({ id }) => id === form.channel.id);
  useEffect(() => {
    if (!formGone) return;
    setForm(undefined);
    // Unless the focus is on something else, as when another window removed it.
    if (document.activeElement === null || document.activeElement === document.body) setRefocus({});
  }, [formGone]);

  // The keychain can be slow to give a topic. The daemon tells of a change once it has, and the form is given it then.
  const unread = form?.kind === 'saved' && form.channel.ntfy !== undefined && form.channel.ntfy.topic === undefined ? form.channel.id : undefined;
  useEffect(() => {
    if (unread === undefined) return;
    let over = false;
    window.agentBoard.notices.get().then((read) => {
      if (over) return;
      setForm((current) => {
        if (current?.kind !== 'saved') return current;
        const channel = withReadTopic(current.channel, read.channels);
        return channel === current.channel ? current : { kind: 'saved', channel };
      });
    }, onError('read the channel'));
    return () => {
      over = true;
    };
  }, [notices, unread, onError]);

  if (notices === undefined) return <Hint>Reading the channels…</Hint>;
  return (
    <div className="alerts-list">
      {notices.channels.map((channel) => (
        <ChannelRow
          key={channel.id}
          channel={channel}
          channels={notices.channels}
          events={notices.events}
          now={now}
          added={added?.channelId === channel.id ? added : undefined}
          // Its settings as they were read; the state as it is now.
          open={form?.kind === 'saved' && form.channel.id === channel.id ? { ...channel, name: form.channel.name, ntfy: form.channel.ntfy, webhook: form.channel.webhook, revision: form.channel.revision } : undefined}
          onSetUp={() => setUp(channel.id)}
          found={bannersFound && form === undefined && channel.id === BANNERS_CHANNEL}
          onClose={() => close({ channelId: channel.id })}
          onRemoved={() => close({})}
          onError={onError}
        />
      ))}
      {form?.kind === 'new' && <NewChannel key={form.of} kind={form.of} channels={notices.channels} events={notices.events} now={now} onClose={(next) => close({}, next)} />}
      {gone && (
        <p className="alerts-row-note" role="status">
          That channel has been removed.
        </p>
      )}
      <div className="alerts-add">
        <Menu
          entries={ADDED_KINDS.map((kind) => ({ label: KINDS[kind].name, icon: <ChannelIcon kind={kind} />, hint: KINDS[kind].hint, onSelect: () => startAdding(kind) }))}
          // The form it opened has the focus by then: the menu's button doesn't take it back.
          onCloseFocus={(event) => {
            if (picked.current) event.preventDefault();
            picked.current = false;
          }}
        >
          <Button ref={add} size="sm" icon={<Plus aria-hidden />}>
            Add a channel
          </Button>
        </Menu>
        <Hint>ntfy for your phone, or a webhook for Slack or Discord.</Hint>
      </div>
    </div>
  );
}

/** The row of the channel being added, with its kind's form. */
function NewChannel({ kind, ...form }: { kind: AddedKind } & ChannelFormProps) {
  const { name, Form } = KINDS[kind];
  return (
    <div className="alerts-row" data-open="true">
      <div className="alerts-row-head">
        <ChannelIcon kind={kind} />
        <span className="alerts-row-text">
          <span className="alerts-row-name">{freeName(form.channels, name)}</span>
          <span className="alerts-row-note">New channel</span>
        </span>
      </div>
      <Form {...form} />
    </div>
  );
}

/** The id of a channel's Set up button, for the focus to come back to. */
const setUpId = (channelId: string) => `alerts-set-up-${channelId}`;

interface ChannelRowProps {
  channel: NoticeChannel;
  channels: readonly NoticeChannel[];
  events: readonly NoticeRoute[];
  now: Date;
  /** The channel while its form is open: its settings and topic as they were read for it. */
  open: NoticeChannel | undefined;
  /** It was just added from this page. */
  added: AddedChannel | undefined;
  /** The banners' row, its set-up shown as a search found it. */
  found: boolean;
  onSetUp(): void;
  onClose(): void;
  onRemoved(): void;
  onError: OnError;
}

function ChannelRow({ channel, channels, events, now, open, added, found, onSetUp, onClose, onRemoved, onError }: ChannelRowProps) {
  const name = channelName(channel);
  const note = channelNote(channel, events, now);
  const banners = channel.id === BANNERS_CHANNEL;
  const test = useSavedTest(channel, open !== undefined);
  const Form = channel.kind === 'banners' ? undefined : KINDS[channel.kind].Form;
  return (
    <div className="alerts-row" data-open={open !== undefined || found} data-testid={`channel-${channel.id}`}>
      <div className="alerts-row-head" role="group" aria-label={name}>
        <ChannelIcon kind={channel.kind} />
        <span className="alerts-row-text">
          <span className="alerts-row-name">{name}</span>
          <span className="alerts-row-note" data-warning={note.warning || undefined} role="status">
            {(channel.state === 'refused' ? undefined : test.words) ?? (added !== undefined && channel.state === 'ok' && channel.lastSentAt === null && channel.waiting.length === 0 ? addedNote(added.testedAt, now) : note.text)}
          </span>
        </span>
        {channel.state === 'trying' && <Tag>Trying again</Tag>}
        {channel.state === 'refused' && (
          <Tag tone="warning">
            <TriangleAlert aria-hidden />
            Not sending
          </Tag>
        )}
        {/* An added channel's form has a test of its own, of what is typed there. */}
        {(banners || (open === undefined && channel.state !== 'refused')) && (
          <Button size="xs" variant="ghost" aria-label={`Test ${name}`} loading={test.testing} disabled={test.testing} onClick={test.run}>
            Test
          </Button>
        )}
        {open === undefined && !found && (
          <Button id={setUpId(channel.id)} size="xs" aria-label={`${channel.state === 'refused' ? 'Fix' : 'Set up'} ${name}`} onClick={onSetUp}>
            {channel.state === 'refused' ? 'Fix' : 'Set up'}
          </Button>
        )}
      </div>
      {(found || (open !== undefined && banners)) && <BannersForm onError={onError} onClose={found ? undefined : onClose} />}
      {open !== undefined && Form !== undefined && (
        <Form key={open.revision} channel={open} changed={channel.revision !== open.revision} channels={channels} events={events} now={now} onReload={onSetUp} onClose={onClose} onRemoved={onRemoved} />
      )}
    </div>
  );
}

/** A saved channel's Test button, and how it went in place of the row's note, until there is news of the channel or its form opens. */
function useSavedTest(channel: NoticeChannel, open: boolean): { testing: boolean; words: string | undefined; run(): void } {
  const { id, state, reason, lastSentAt, revision } = channel;
  const [testing, setTesting] = useState(false);
  const [words, setWords] = useState<string>();
  useEffect(() => setWords(undefined), [state, reason, lastSentAt, revision, open]);
  const run = () => {
    setTesting(true);
    setWords(undefined);
    const { notices, setup } = window.agentBoard;
    const words =
      id === BANNERS_CHANNEL
        ? // The app draws the banners, so it tries them itself.
          setup.testNotification().then(({ shown }) => (shown ? 'Test sent. A banner should show now.' : 'macOS can’t show banners from this app.'))
        : notices.test({ channelId: id }).then((result) => (result.sent ? testSentWords(channel) : `The test failed. ${troubleWords(result.reason, channel)}.`));
    words.then(
      (said) => {
        setTesting(false);
        setWords(said);
      },
      () => {
        setTesting(false);
        setWords('The test could not be sent.');
      },
    );
  };
  return { testing, words, run };
}
