import { useEffect, useState } from 'react';
import type { PressMessage as Press, ReviewPage } from '@agent-board/daemon/protocol';
import { useChatSetting } from './chat-parts';

/**
 * What a press was on, as its pill says it: the finding's title, quoted, from the agent's review page; else the
 * finding's id, once the page no longer has it; else, for a button on the tab foot, the pull request.
 */
export function pressedOn(press: Press, pages: readonly ReviewPage[] | undefined): string {
  if (press.findingId === null) return press.pr;
  const page = pages?.find((one) => one.pr === press.pr);
  for (const tab of page?.tabs ?? []) {
    for (const block of tab.blocks) {
      if (block.kind !== 'findings') continue;
      const finding = block.items.find((item) => item.id === press.findingId);
      if (finding !== undefined) return `“${finding.title}”`;
    }
  }
  return `finding ${press.findingId}`;
}

/** A press of a button on the agent's review page: the user's own message, drawn as what they pressed, never its words. */
export function PressMessage({ press, at }: { press: Press; at?: string }) {
  const { reviewPages } = useChatSetting();
  return (
    <div className="chat-user chat-press" data-testid="chat-user" data-press={press.id} data-at={at}>
      <span className="chat-press-from">You · from its review</span>
      <span>
        Pressed <strong>{press.label}</strong> on {pressedOn(press, reviewPages)}
      </span>
    </div>
  );
}

/**
 * The agent's review pages, read once `wanted` (its chat shows a press) and kept current, for the titles its presses
 * were on. Undefined until read, or when not wanted.
 */
export function useReviewPages(sessionId: string, wanted: boolean): readonly ReviewPage[] | undefined {
  const [pages, setPages] = useState<{ sessionId: string; pages: readonly ReviewPage[] }>();
  useEffect(() => {
    if (!wanted) return undefined;
    let live = true;
    const read = () => {
      void window.agentBoard.reviews.pages(sessionId).then(
        (found) => {
          if (live) setPages({ sessionId, pages: found });
        },
        () => {},
      );
    };
    read();
    const stop = window.agentBoard.reviews.onPagesChanged((change) => {
      if (change.sessionId === sessionId) read();
    });
    return () => {
      live = false;
      stop();
    };
  }, [sessionId, wanted]);
  return wanted && pages?.sessionId === sessionId ? pages.pages : undefined;
}
