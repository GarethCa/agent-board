// What the forms of an ntfy channel and a webhook share: the calls that test and save one, what waits for it, the events
// it is sent, and its foot. Each form brings its own fields.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Lock, RotateCw, Send, TriangleAlert } from 'lucide-react';
import type { NewNoticeChannel, NoticeChannel, NoticeChannelChange, NoticeEvent, NoticeReason, NoticeRoute } from '@agent-board/daemon/protocol';
import { errorMessage } from '../../../../shared/errors';
import { Button, Checkbox, ErrorText, Fieldset, Hint } from '../../ui';
import { asksForOwnNetwork, formProblem } from './channel-draft';
import { channelName, EVENT_NAMES, leftNowhere, tickedAtFirst, troubleWords, whenWords, type Taker } from './channel-words';
import { RemoveChannelDialog } from './RemoveChannelDialog';

/** What the form is doing, for its buttons to wait. */
type Doing = 'testing' | 'saving' | undefined;

export interface ChannelFormProps {
  /** The saved channel it changes, with what of it was read for the form; undefined to add one. */
  channel?: NoticeChannel;
  /** The saved channel was changed since the form was given it, by another window or program. */
  changed?: boolean;
  /** Opens the form afresh on the channel as it is now. */
  onReload?: () => void;
  /** Every channel there is, for a new one's name to differ. */
  channels: readonly NoticeChannel[];
  events: readonly NoticeRoute[];
  now: Date;
  /** Closed, by Cancel or once added or saved. Everything typed goes with it. */
  onClose: (added?: AddedChannel) => void;
  /** Closed as its channel was removed. */
  onRemoved?: () => void;
}

/** The channel the form added, and when a test of it as it was added went out. */
export interface AddedChannel {
  channelId: string;
  testedAt: string | undefined;
}

/** What a kind's form has typed in it, read as a call is made. */
interface Typed {
  /** The host the address typed is at, if there is one. */
  host: string | undefined;
  /** The host that was ticked as on the user's own network as the form opened. */
  ownHost: string | undefined;
  created(): NewNoticeChannel;
  changes(): NoticeChannelChange;
  /** Who a test goes to, for the words of what comes of it. */
  taker(): Taker;
}

type ChannelFormState = ReturnType<typeof useChannelForm>;

/** The state every channel's form has, whatever its fields are. */
export function useChannelForm({ channel, events, onClose }: ChannelFormProps, { host, ownHost, created, changes, taker }: Typed) {
  /** A call can end after the form has gone: another form may be open by then, which that must not close. */
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const close = (added?: AddedChannel) => {
    if (here.current) onClose(added);
  };
  /** The host the own-network tick is offered for: the daemon asked for it, or it is ticked. */
  const [offered, setOffered] = useState(ownHost);
  /** The events a new channel is sent; a saved one's are changed in the list of events. */
  const [ticked, setTicked] = useState<ReadonlySet<NoticeEvent>>(() => new Set(tickedAtFirst(events)));
  const [doing, setDoing] = useState<Doing>();
  const [problem, setProblem] = useState<string>();
  const [tested, setTested] = useState<{ sent: true; at: string; seconds: number } | { sent: false; reason: NoticeReason; taker: Taker }>();

  /** Something was typed: what was said of it before goes. */
  const edited = () => {
    setTested(undefined);
    setProblem(undefined);
  };

  const run = <T,>(what: Doing, call: () => Promise<T>, done: (result: T) => void = () => undefined) => {
    setDoing(what);
    edited();
    call().then(
      (result) => {
        setDoing(undefined);
        done(result);
      },
      (failure: unknown) => {
        setDoing(undefined);
        const message = errorMessage(failure);
        if (asksForOwnNetwork(message)) setOffered(host);
        setProblem(formProblem(message));
      },
    );
  };

  const { notices } = window.agentBoard;
  const test = () => {
    const to = taker();
    const started = performance.now();
    run('testing', () => notices.test(channel === undefined ? { channel: created() } : { channelId: channel.id, ...changes() }), (result) => {
      setTested(result.sent ? { sent: true, at: new Date().toISOString(), seconds: (performance.now() - started) / 1000 } : { ...result, taker: to });
      // A name can turn out to be on the user's own network only once it is looked up.
      if (!result.sent && result.reason === 'address-not-allowed') setOffered(host);
    });
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (doing !== undefined) return;
    const testedAt = tested?.sent === true ? tested.at : undefined;
    if (channel === undefined)
      run('saving', () => notices.addChannel({ channel: created(), events: [...ticked] }), (added) => close({ channelId: added.channels.at(-1)!.id, testedAt }));
    else
      run('saving', () => notices.updateChannel({ channelId: channel.id, ...changes() }), () => close());
  };

  return { here, close, offered, setOffered, ticked, setTicked, doing, problem, tested, edited, run, test, save };
}

interface FrameProps {
  form: ChannelFormState;
  of: ChannelFormProps;
  /** The kind as its form names it: "New ntfy channel", "Add ntfy". */
  kind: string;
  /** What is said of a test that was sent. */
  sentWords(seconds: number): string;
  /** What is sent, in a line. */
  hint: ReactNode;
  children: ReactNode;
}

/** A channel's form around its own fields. */
export function ChannelForm({ form, of: { channel, changed = false, events, now, onReload, onRemoved }, kind, sentWords, hint, children }: FrameProps) {
  const { doing, tested, problem, ticked, run } = form;
  const [removing, setRemoving] = useState(false);
  const { notices } = window.agentBoard;
  const refused = channel?.state === 'refused';
  const waiting = channel?.waiting.length ?? 0;
  return (
    <form className="alerts-form" onSubmit={form.save} aria-label={channel === undefined ? `New ${kind} channel` : `Set up ${channelName(channel)}`}>
      {/* Its own save changes the channel too, just before the form closes. */}
      {changed && doing !== 'saving' && (
        <div className="alerts-problem" data-warning role="alert">
          <span>This channel was changed after you opened it. What is below is how it was.</span>
          <span className="alerts-actions">
            <Button size="xs" icon={<RotateCw aria-hidden />} disabled={doing !== undefined} onClick={onReload}>
              Show it as it is now
            </Button>
          </span>
        </div>
      )}
      {channel !== undefined && waiting > 0 && (
        <div className="alerts-problem" data-warning={refused || undefined}>
          <span>
            {channel.state === 'ok' ? '' : `${troubleWords(channel.reason, channel)}. `}
            {waiting === 1 ? '1 notification waits' : `${waiting} notifications wait`}, the oldest from {whenWords(channel.waiting[0]!.at, now)}.
          </span>
          <span className="alerts-actions">
            <Button size="xs" icon={<RotateCw aria-hidden />} disabled={doing !== undefined} onClick={() => run('saving', () => notices.retry(channel.id))}>
              Try again now
            </Button>
            <Button size="xs" variant="ghost" disabled={doing !== undefined} onClick={() => run('saving', () => notices.drop(channel.id))}>
              {waiting === 1 ? 'Drop it' : `Drop the ${waiting}`}
            </Button>
          </span>
        </div>
      )}
      {children}
      <div className="alerts-test">
        <Button size="sm" icon={<Send aria-hidden />} loading={doing === 'testing'} disabled={doing !== undefined} onClick={form.test}>
          Send a test
        </Button>
        <span role="status" className="alerts-result" data-sent={tested?.sent}>
          {tested?.sent === true && (
            <>
              <Check aria-hidden />
              {refused && waiting > 0 ? `It works. Save to send the ${waiting === 1 ? 'one' : waiting} waiting.` : sentWords(tested.seconds)}
            </>
          )}
          {tested?.sent === false && (
            <>
              <TriangleAlert aria-hidden />
              {troubleWords(tested.reason, tested.taker)}.
            </>
          )}
        </span>
      </div>
      <Hint>{hint}</Hint>
      {channel === undefined && (
        <Fieldset legend="Send here">
          {events.map(({ event }) => (
            <Checkbox
              key={event}
              label={EVENT_NAMES[event]}
              checked={ticked.has(event)}
              onChange={({ target }) =>
                form.setTicked((current) => {
                  const next = new Set(current);
                  if (target.checked) next.add(event);
                  else next.delete(event);
                  return next;
                })
              }
            />
          ))}
          <Hint>Ticked: events you already get.</Hint>
        </Fieldset>
      )}
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
      <div className="alerts-foot">
        {channel !== undefined && (
          <Button size="sm" variant="ghost" className="alerts-foot-start" disabled={doing === 'saving'} onClick={() => setRemoving(true)}>
            Remove channel
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={doing === 'saving'} onClick={() => form.close()}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" loading={doing === 'saving'} disabled={doing !== undefined}>
          {channel === undefined ? `Add ${kind}` : 'Save'}
        </Button>
      </div>
      {removing && channel !== undefined && (
        <RemoveChannelDialog channel={channel} consequences={leftNowhere(events, channel.id)} onClose={() => setRemoving(false)} onRemoved={() => form.here.current && onRemoved?.()} />
      )}
    </form>
  );
}

interface OwnNetworkTickProps {
  form: ChannelFormState;
  /** The host typed, and whether what is sent to it can be read on the way. */
  host: string | undefined;
  plain: boolean;
  checked: boolean;
  onChange(ownHost: string | undefined): void;
  /** What can be read on the way. */
  readable: string;
}

/** The tick that lets a channel be on the user's own network: there once the address typed asks for it. */
export function OwnNetworkTick({ form, host, plain, checked, onChange, readable }: OwnNetworkTickProps) {
  if (host === undefined || !(plain || host === form.offered)) return null;
  return (
    <div className="alerts-own-network">
      <Checkbox
        label="This is on my own network"
        checked={checked}
        onChange={(event) => {
          form.setOffered(host);
          onChange(event.target.checked ? host : undefined);
        }}
      />
      {plain && (
        <p className="alerts-warning" data-testid="plain-http-warning">
          <TriangleAlert aria-hidden />
          {readable} can be read on any network this Mac joins. Use https to avoid that.
        </p>
      )}
    </div>
  );
}

/** A secret the keychain has, which is never shown: only replaced, or removed if the channel can do without it. `trouble`: what is wrong with it. */
export function SavedSecret({ label, trouble, onReplace, onRemove }: { label: string; trouble: string | undefined; onReplace(): void; onRemove?(): void }) {
  return (
    <div className="ui-field" role="group" aria-label={label}>
      <span className="ui-field-name">{label}</span>
      <div className="alerts-token" data-warning={trouble !== undefined || undefined}>
        {trouble === undefined ? <Lock aria-hidden /> : <TriangleAlert aria-hidden />}
        <span>{trouble ?? 'Saved in your keychain'}</span>
        <Button size="xs" variant={trouble === undefined ? 'secondary' : 'primary'} autoFocus={trouble !== undefined} onClick={onReplace}>
          Replace
        </Button>
        {onRemove !== undefined && (
          <Button size="xs" variant="ghost" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
    </div>
  );
}

/** The input of a secret, which takes the focus as it comes in place of the button that asked for it, once `asked` was called. */
export function useSecretInput(shown: boolean) {
  const input = useRef<HTMLInputElement>(null);
  const replaced = useRef(false);
  useEffect(() => {
    if (!replaced.current || !shown) return;
    replaced.current = false;
    input.current?.focus();
  }, [shown]);
  return { input, typed: () => input.current?.value.trim() ?? '', asked: () => void (replaced.current = true) };
}
