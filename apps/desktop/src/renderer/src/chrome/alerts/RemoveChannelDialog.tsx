import type { NoticeChannel } from '@agent-board/daemon/protocol';
import { useAction } from '../../use-action';
import { Button, Dialog, ErrorText } from '../../ui';
import { channelName } from './channel-words';

/** Asks before a channel goes. `consequences`: a sentence for each event that would then be sent nowhere. */
export function RemoveChannelDialog({ channel, consequences, onClose, onRemoved }: { channel: NoticeChannel; consequences: readonly string[]; onClose(): void; onRemoved(): void }) {
  const { busy, error, run } = useAction();
  const waiting = channel.waiting.length;
  return (
    <Dialog
      role="alertdialog"
      title={`Remove ${channelName(channel)}?`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={busy} onClick={() => run(() => window.agentBoard.notices.removeChannel(channel.id), onRemoved)}>
            Remove
          </Button>
        </>
      }
    >
      <p>
        {['Nothing more is sent to it, and its details are deleted.', ...(waiting > 0 ? [waiting === 1 ? 'The one waiting is dropped.' : `The ${waiting} waiting are dropped.`] : []), ...consequences].join(' ')}
      </p>
      {error !== undefined && <ErrorText>{error}</ErrorText>}
    </Dialog>
  );
}
