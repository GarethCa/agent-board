import { describe, expect, it } from 'vitest';
import type { Agent, SessionInfo } from '@agent-board/daemon/protocol';
import { paneAmiss, statusText } from './pane-status';

const ended = (over: Partial<SessionInfo>) => ({ exitCode: null, stoppedByRestart: false, ...over }) as SessionInfo;
const agent = (state: Agent['state']) => ({ state, shellSessionId: null }) as Agent;

describe('statusText', () => {
  it('says how a shell ended, with its exit code when it has one', () => {
    expect(statusText({ state: 'exited', ended: ended({ exitCode: 0 }) }, undefined)).toBe('exited (0)');
    expect(statusText({ state: 'exited' }, undefined)).toBe('exited');
    expect(statusText({ state: 'exited', ended: ended({ stoppedByRestart: true }) }, undefined)).toBe('stopped by a restart');
  });

  it("says an agent's own state once its session ended", () => {
    expect(statusText({ state: 'exited' }, agent('hibernated'))).toBe('paused');
    expect(statusText({ state: 'exited' }, agent('done'))).toBe('ended');
    expect(statusText({ state: 'exited', ended: ended({ exitCode: 1 }) }, agent('failed'))).toBe('exited (1)');
  });

  it('says why a session could not be opened', () => {
    expect(statusText({ state: 'unavailable', problem: 'no such session' }, undefined)).toBe('could not open the session: no such session');
  });
});

describe('paneAmiss', () => {
  it('is a pane with no running session, not one still attaching', () => {
    expect((['attaching', 'attached', 'exited', 'detached', 'unavailable'] as const).filter((state) => paneAmiss({ state }))).toEqual(['exited', 'detached', 'unavailable']);
  });
});
