// The whiteboards the daemon asks the app to draw for agents (`whiteboard.exportRequested`), apart from Electron:
// each is made as the user's own exports are, handed back as bytes, and stopped once nobody waits for it. No file is
// written here: an agent's own command does that, in its own shell.
import type { DaemonLink } from '@agent-board/daemon/client';
import type { WhiteboardExportRequestedEvent } from '@agent-board/daemon/protocol';
import { errorMessage } from '../shared/errors';
import type { AgentAsk } from './exporter';

export interface AgentExportsOptions {
  call: DaemonLink['call'];
  make(ask: AgentAsk, signal: AbortSignal): Promise<{ bytes: Buffer; scale: number }>;
}

export function createAgentExports({ call, make }: AgentExportsOptions) {
  const wanted = new Map<string, AbortController>();
  return {
    /** Resolves once the daemon has its answer. */
    async requested({ id, whiteboardId, format, section }: WhiteboardExportRequestedEvent): Promise<void> {
      const stop = new AbortController();
      wanted.set(id, stop);
      try {
        const { bytes, scale } = await make({ id: whiteboardId, format, section }, stop.signal);
        if (!stop.signal.aborted) await call('whiteboardExport.deliver', { id, data: bytes.toString('base64'), scale });
      } catch (error) {
        if (!stop.signal.aborted) await call('whiteboardExport.fail', { id, message: errorMessage(error) }).catch(() => {});
      } finally {
        wanted.delete(id);
      }
    },
    dropped: (id: string): void => wanted.get(id)?.abort(new Error('nobody waits for it any more')),
  };
}
