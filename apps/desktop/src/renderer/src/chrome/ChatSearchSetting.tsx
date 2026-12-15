import { useEffect, useState } from 'react';
import { Button, Hint, Switch } from '../ui';

type OnError = (action: string) => (error: unknown) => void;

/**
 * Whether ⌘K finds agents by what was said in their conversations, from an index of them kept on this Mac. On by
 * default; off, the index is emptied. Clearing it reads every agent's conversation into it again.
 */
export function ChatSearchSetting({ onError }: { onError: OnError }) {
  const [on, setOn] = useState<boolean>();
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);

  useEffect(() => {
    window.agentBoard.flowEdges.settings().then((settings) => setOn(settings.searchChats), onError('read the search setting'));
    return window.agentBoard.flowEdges.onSettingsChanged((event) => setOn(event.settings.searchChats));
  }, [onError]);

  const clear = () => {
    setClearing(true);
    window.agentBoard.agents
      .clearChatIndex()
      .then(() => setCleared(true), onError('clear the search index'))
      .finally(() => setClearing(false));
  };

  return (
    <>
      <Switch
        label="Search conversations"
        checked={on ?? false}
        disabled={on === undefined}
        data-testid="search-chats"
        onChange={(event) =>
          void window.agentBoard.flowEdges.setSettings({ searchChats: event.target.checked }).then((settings) => setOn(settings.searchChats), onError('change the search setting'))
        }
      />
      <Hint>
        ⌘K finds an agent by what you and it said: its messages and the calls it made, not what the calls gave back. The index of them stays on this
        Mac, next to the board&apos;s database. Off, it is emptied.
      </Hint>
      <Hint>
        <Button size="sm" disabled={clearing || on !== true} data-testid="clear-chat-index" onClick={clear}>
          Clear the search index
        </Button>{' '}
        {cleared ? 'Cleared: the conversations are read again.' : 'Reads every conversation again, from scratch.'}
      </Hint>
    </>
  );
}
