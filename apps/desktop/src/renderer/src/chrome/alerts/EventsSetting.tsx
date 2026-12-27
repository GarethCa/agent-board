import { useId, useState } from 'react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import type { NoticeRoute, NoticesView } from '@agent-board/daemon/protocol';
import { Checkbox, Fieldset, Hint, Segmented, Tag, Truncate } from '../../ui';
import { channelName, EVENT_NAMES } from './channel-words';
import { EVENT_NOTES, routeChips, withChannel } from './routes';
import { useNotices } from './use-notices';

type OnError = (action: string) => (error: unknown) => void;

/** Settings › Alerts › Tell me when: each event the daemon can tell of, with where it goes, opening on where to send it. One is open at a time. */
export function EventsSetting({ onError }: { onError: OnError }) {
  const notices = useNotices(onError);
  const [open, setOpen] = useState<NoticeRoute['event']>();
  if (notices === undefined) return <Hint>Reading the events…</Hint>;
  return (
    <div className="alerts-list">
      {notices.events.map((route) => (
        <EventRow
          key={route.event}
          route={route}
          notices={notices}
          open={open === route.event}
          onToggle={() => setOpen((current) => (current === route.event ? undefined : route.event))}
          onError={onError}
        />
      ))}
    </div>
  );
}

interface EventRowProps {
  route: NoticeRoute;
  notices: NoticesView;
  open: boolean;
  onToggle(): void;
  onError: OnError;
}

function EventRow({ route, notices, open, onToggle, onError }: EventRowProps) {
  const body = useId();
  const chips = routeChips(route, notices.channels);
  return (
    <div className="alerts-row" data-open={open} data-testid={`event-${route.event}`}>
      <button type="button" className="alerts-row-head alerts-event" aria-expanded={open} aria-controls={open ? body : undefined} onClick={onToggle}>
        <ChevronRight className="alerts-event-chevron" aria-hidden />
        <span className="alerts-row-text">
          <span className="alerts-row-name">{EVENT_NAMES[route.event]}</span>
          <span className="alerts-row-note">{EVENT_NOTES[route.event]}</span>
        </span>
        <span className="alerts-chips">
          {chips.length === 0 && <Tag>Not sent</Tag>}
          {chips.map(({ id, label, warning }) => (
            <Tag key={id} tone={warning ? 'warning' : undefined} title={warning ? `${label} is not sending` : undefined}>
              {warning && <TriangleAlert role="img" aria-label="Not sending:" />}
              <Truncate text={label} title={warning ? null : label} />
            </Tag>
          ))}
        </span>
      </button>
      {open && <EventBody id={body} route={route} notices={notices} onError={onError} />}
    </div>
  );
}

function EventBody({ id, route, notices, onError }: { id: string; route: NoticeRoute; notices: NoticesView; onError: OnError }) {
  const { event } = route;
  /** What was just picked, shown until the daemon has it: a second tick adds to the first rather than undo it. */
  const [picked, setPicked] = useState<string[]>();
  const channels = picked ?? route.channels;
  const save = (change: Partial<Pick<NoticeRoute, 'channels' | 'inQuietHours'>>) => window.agentBoard.notices.setEvent({ event, ...change }).catch(onError('change where it goes'));
  const tick = (channelId: string, ticked: boolean) => {
    const next = withChannel(channels, channelId, ticked);
    setPicked(next);
    void save({ channels: next }).finally(() => setPicked((current) => (current === next ? undefined : current)));
  };
  return (
    <div id={id} className="alerts-form">
      <Fieldset legend="Send it to" className="alerts-send-to">
        {notices.channels.map((channel) => (
          <Checkbox key={channel.id} label={channelName(channel)} checked={channels.includes(channel.id)} onChange={({ target }) => tick(channel.id, target.checked)} />
        ))}
      </Fieldset>
      {event === 'finished' && <Hint>At most one for each agent every 5 minutes.</Hint>}
      {notices.quietHours.on && (
        <div className="alerts-in-quiet">
          <span>In quiet hours</span>
          <Segmented
            aria-label="In quiet hours"
            options={[
              { id: 'wait', label: `Wait until ${notices.quietHours.until}` },
              { id: 'send', label: 'Send anyway' },
            ]}
            value={route.inQuietHours}
            onChange={(inQuietHours) => void save({ inQuietHours })}
          />
        </div>
      )}
    </div>
  );
}
