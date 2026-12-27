import { useEffect, useMemo, useState } from 'react';
import type { NoticesView } from '@agent-board/daemon/protocol';
import { knownEvents } from './routes';

type OnError = (action: string) => (error: unknown) => void;

/**
 * Where notifications go, each channel's state and the quiet hours: read as the component mounts, then followed.
 * Undefined until the daemon says. An event only a newer daemon knows is left out. A change is told to every window, this one included, so a call needs no answer
 * applied.
 */
export function useNotices(onError: OnError): NoticesView | undefined {
  const [notices, setNotices] = useState<NoticesView>();
  useEffect(() => {
    let changed = false;
    let gone = false;
    const off = window.agentBoard.notices.onChanged((change) => {
      changed = true;
      setNotices(change.notices);
    });
    window.agentBoard.notices.get().then((read) => {
      if (!changed && !gone) setNotices(read);
    }, onError('read where notifications go'));
    return () => {
      gone = true;
      off();
    };
  }, [onError]);
  return useMemo(() => notices && { ...notices, events: knownEvents(notices.events) }, [notices]);
}

/** The time now, kept to the half minute, for the words that count from it. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
