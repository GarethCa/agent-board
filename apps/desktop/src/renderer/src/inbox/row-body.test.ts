import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';

const { reportDone } = await import('./row-body');

const flagged = { sessionId: 's1', name: 'Release notes', flag: { id: 7, to: 'user', reason: 'GitHub CLI is signed out', run: 'gh auth login' }, trustFolder: null, undelivered: [] } as unknown as Agent;

describe("I've done it on an outside card", () => {
  it('tells the agent the command was run, then clears its flag', async () => {
    const order: string[] = [];
    const agents = {
      answer: vi.fn(async (sessionId: string, text: string) => void order.push(`answer ${sessionId} ${text}`)),
      dismissFlag: vi.fn(async (sessionId: string, flagId: number) => void order.push(`dismiss ${sessionId} ${flagId}`)),
    };
    await reportDone(flagged, 'gh auth login', agents);
    expect(order).toEqual(['answer s1 Done: gh auth login', 'dismiss s1 7']);
  });

  it('leaves the flag up when the reply fails', async () => {
    const agents = { answer: vi.fn(async () => Promise.reject(new Error('gone'))), dismissFlag: vi.fn(async () => undefined) };
    await expect(reportDone(flagged, 'gh auth login', agents)).rejects.toThrow('gone');
    expect(agents.dismissFlag).not.toHaveBeenCalled();
  });
});
