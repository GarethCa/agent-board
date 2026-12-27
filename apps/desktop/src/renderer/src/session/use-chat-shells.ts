import { useEffect, useMemo, useRef, useState } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { Transcript } from './chat';
import type { ChatShells } from './chat-parts';
import type { ToldShells } from './shell-card';
import { chatShells, followShells, seeShells, type ListedShell, type SeenShell } from './shells';
import type { ChatShellTray } from './use-shell-tray';

/** The workflows and shells the board has listed for an agent while its chat was open; one it lists no more is held for a while. */
function useSeenShells({ shells, workflows }: Pick<Agent, 'shells' | 'workflows'>): SeenShell[] {
  // An older daemon lists no workflows at all.
  const listed = useMemo<ListedShell[]>(() => [...((workflows as Agent['workflows'] | undefined) ?? []), ...shells], [shells, workflows]);
  const [seen, setSeen] = useState(() => seeShells([], listed, performance.now()));
  useEffect(() => followShells(seen, listed, setSeen), [listed, seen]);
  return seen;
}

/**
 * Tells `tray` the shells and workflows of a chat, worked out from its transcript and the board's list, and gives the chat what its
 * badges need. Nothing is told until the transcript is read, nor by a chat that isn't on show.
 */
export function useChatShells(active: boolean, agent: Pick<Agent, 'shells' | 'workflows'>, transcript: Transcript | undefined, tray: ChatShellTray | undefined): ChatShells | undefined {
  const seen = useSeenShells(agent);
  const now = useMemo<ToldShells | undefined>(() => {
    if (transcript === undefined) return undefined;
    return transcript.status === 'ok' ? chatShells(transcript.entries, seen, transcript.first) : chatShells([], seen);
  }, [transcript, seen]);
  // The transcript grows with every reply, and its shells seldom change: the same ones stay the same object, so the
  // chat's badges aren't all drawn again.
  const last = useRef(now);
  if (JSON.stringify(last.current) !== JSON.stringify(now)) last.current = now;
  const told = last.current;

  const { at, onBadge, onHeard } = tray ?? {};
  useEffect(() => {
    if (active && told !== undefined) onHeard?.(told);
  }, [active, told, onHeard]);
  return useMemo(() => (told === undefined || onBadge === undefined ? undefined : { byCall: new Map(told.list.map((shell) => [shell.id, shell])), at, onPress: onBadge }), [told, at, onBadge]);
}
