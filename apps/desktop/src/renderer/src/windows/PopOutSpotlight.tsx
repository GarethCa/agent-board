import { tileSubjectOf, windowOpensBeside } from '../chrome/board-spotlight';
import { rowKeyOf, Spotlight, surfaceOfSubject, windowTargetOf, type PickAsks } from '../chrome/Spotlight';
import type { BoardSubject } from '../chrome/spotlight-results';
import type { WindowTarget } from '../../../preload/api';
import { requestTab } from '../session/tab-request';
import { useLiveLists } from './use-live-lists';

/**
 * A popped-out window's ⌘K switcher: the same panel as the board's. ↵ shows the session picked in this window instead,
 * or brings forward the OS window it is out in already, the focus back where it was here. What the board does (a
 * zone, New agent) is asked of the board's window, which comes forward; so is a session picked in a tab window, which
 * has no session of its own to switch. ⇧↵ shows the session's tile on the board, whose window comes forward; this one
 * stays as it is. A pull request or page opens as a tab here; ⌘↵ opens a session, pull request or page beside what this
 * window shows, in a pane of its own, but not in an agent's window an agent `popped` out in another, which comes forward.
 * Whatever opens here, the board goes to the session's tile behind, its window left where it is (`follow`).
 */
export function PopOutSpotlight({ target, popped, onSwitched }: { target: WindowTarget; popped: readonly string[]; onSwitched(to: WindowTarget): void }) {
  const { agents, shells, zones } = useLiveLists();
  const { windows } = window.agentBoard;

  /** Takes the board to the tile of what was picked, its window neither forward nor in focus. */
  const follow = (subject: BoardSubject) => {
    const picked = tileSubjectOf(subject, agents);
    const tile = picked && windowTargetOf(picked);
    if (tile !== undefined) void windows.requestBoard({ kind: 'follow', target: tile });
  };

  const onPick = (from: WindowTarget, subject: BoardSubject, asks: PickAsks): boolean | Promise<boolean> => {
    if (subject.kind === 'zone') {
      void windows.requestBoard({ kind: 'zone', zoneId: subject.zone.id });
      return true;
    }
    const to = windowTargetOf(subject);
    if (asks === 'board' && to !== undefined) {
      void windows.requestBoard({ kind: 'tile', target: to });
      return true;
    }
    const surface = surfaceOfSubject(subject);
    const beside = asks === 'beside';
    if (surface !== undefined && (beside || subject.kind === 'pr' || subject.kind === 'web' || subject.kind === 'document')) {
      requestTab(from.id, surface, { beside });
      follow(subject);
      return true;
    }
    if (to === undefined) return false;
    if (from.kind === 'tabs') {
      void windows.requestBoard({ kind: 'open', target: to });
      return true;
    }
    follow(subject);
    // Out in another OS window already, that one comes forward and the focus stays here.
    return windows.switchPopOut(to).then(
      (done) => {
        if (done === 'switched') onSwitched(to);
        return done === 'switched';
      },
      () => false,
    );
  };

  const zoneOf = ({ kind, id }: WindowTarget): string | null =>
    (kind === 'session' ? agents.find((agent) => agent.sessionId === id)?.zoneId : shells?.find((shell) => shell.id === id)?.zoneId) ?? null;

  return (
    <Spotlight
      agents={agents}
      shells={shells}
      zones={zones}
      placeOf={() => ({ context: target, mode: target.kind === 'tabs' ? 'open' : 'switch', current: rowKeyOf(target), opensBeside: windowOpensBeside(target.kind === 'session', popped) })}
      onPick={onPick}
      onPickCurrent={follow}
      canStartAgent={zones.some((zone) => zone.repoRoot !== null)}
      onNewAgent={(from, name) => void windows.requestBoard({ kind: 'newAgent', name, zoneId: zoneOf(from) })}
      onCrew={(from, prefab, describe) => void windows.requestBoard({ kind: 'crew', prefab, zoneId: zoneOf(from), ...(describe === true ? { describe } : {}) })}
    />
  );
}
