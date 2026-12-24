import type { DaemonLink } from '@agent-board/daemon/client';
import type { DaemonMethods, IntakeGraph, IntakeItemStatus, IntakePlace } from '@agent-board/daemon/protocol';
import { INTAKE_IPC } from '../preload/api';
import { forwardEvents, sendToAllWindows } from './broadcast';
import { passthrough, passthroughVoid } from './passthrough';

/** The intake IPC the preload's `intake` API calls: a flow board reads its flows and their items, hears each change, and saves the user's edits. */
export function registerIntakeIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['intake.updated'], INTAKE_IPC.changed);
  forwardEvents(daemon, ['intake.item'], INTAKE_IPC.itemChanged);
  forwardEvents(daemon, ['intake.loose'], INTAKE_IPC.looseChanged);
  // Live changes are told only to a connection that read `intake.live`, and nothing is told while there is none.
  daemon.onConnected(() => sendToAllWindows(INTAKE_IPC.reset));

  passthrough(daemon, INTAKE_IPC.list, 'intake.list', (boardId?: string) => (boardId === undefined ? {} : { boardId }));
  passthrough(daemon, INTAKE_IPC.get, 'intake.get', (id: string) => ({ id }));
  passthrough(daemon, INTAKE_IPC.items, 'intake.items', (flowId: string, status?: IntakeItemStatus, limit?: number) => ({
    flowId,
    ...(status === undefined ? {} : { status }),
    ...(limit === undefined ? {} : { limit }),
  }));
  passthrough(daemon, INTAKE_IPC.trail, 'intake.trail', (itemId: string) => ({ itemId }));
  passthrough(daemon, INTAKE_IPC.origins, 'intake.origins');
  passthrough(daemon, INTAKE_IPC.testFire, 'intake.testFire', (flowId: string, itemId: string) => ({ flowId, itemId }));
  // The daemon checks the change and saves it as the user's.
  passthrough(daemon, INTAKE_IPC.save, 'intake.save', (change: DaemonMethods['intake.save']['params']) => change);
  passthrough(daemon, INTAKE_IPC.keep, 'intake.keep', (id: string) => ({ id }));
  passthroughVoid(daemon, INTAKE_IPC.discard, 'intake.discard', (id: string) => ({ id }));
  passthrough(daemon, INTAKE_IPC.log, 'intake.log', (flowId: string, limit?: number) => ({ flowId, limit }));
  // A replay does nothing and writes nothing: the sheet shows what a change would do before it is saved.
  passthrough(daemon, INTAKE_IPC.replay, 'intake.replay', (flowId: string, graph: IntakeGraph, nodeId?: string) => ({ flowId, graph, ...(nodeId === undefined ? {} : { nodeId }) }));
  passthrough(daemon, INTAKE_IPC.answers, 'intake.answers', (flowId: string, nodeId: string, limit?: number) => ({ flowId, nodeId, ...(limit === undefined ? {} : { limit }) }));
  // Places and loose steps are no version: the daemon checks them and keeps them beside the flows.
  passthrough(daemon, INTAKE_IPC.arrange, 'intake.arrange', (id: string, places: Record<string, IntakePlace>) => ({ id, places }));
  passthrough(daemon, INTAKE_IPC.loose, 'intake.loose', (boardId: string) => ({ boardId }));
  passthrough(daemon, INTAKE_IPC.setLoose, 'intake.setLoose', (boardId: string, graph: IntakeGraph, places: Record<string, IntakePlace>) => ({ boardId, graph, places }));
  passthrough(daemon, INTAKE_IPC.webhook, 'intake.webhook', (flowId: string, sourceId: string) => ({ flowId, sourceId }));
  passthrough(daemon, INTAKE_IPC.webhookSecret, 'intake.webhookSecret', (flowId: string, sourceId: string) => ({ flowId, sourceId }));
  passthrough(daemon, INTAKE_IPC.sendNow, 'intake.sendNow', (itemId: string) => ({ itemId }));
  // The read also signs this connection up for the live changes `intake.updated` tells.
  passthrough(daemon, INTAKE_IPC.live, 'intake.live', (boardId: string) => ({ boardId }));
  passthrough(daemon, INTAKE_IPC.ok, 'intake.ok', (itemId: string, heldAt: string, version: number) => ({ itemId, heldAt, version }));
  passthrough(daemon, INTAKE_IPC.done, 'intake.done', (itemId: string, heldAt: string, version: number) => ({ itemId, heldAt, version }));
  passthrough(daemon, INTAKE_IPC.drop, 'intake.drop', (itemId: string) => ({ itemId }));
}
