import { ipcMain, type WebContents } from 'electron';
import type { DaemonLink } from '@agent-board/daemon/client';
import type { SimulatorInput } from '@agent-board/daemon/protocol';
import { SIMULATOR_IPC } from '../preload/api';
import { forwardEvents } from './broadcast';
import { passthrough } from './passthrough';
import { SimulatorHolds } from './simulator-holds';

/**
 * The simulators IPC the preload's `simulators` API calls: Xcode's devices, booting and shutting them down, their input
 * and screenshots, the moves between a huddle's pop-up and the board, and the windows' wants of their screens, each window's its own and let go of as it closes or reloads.
 */
export function registerSimulatorIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['simulators.updated'], SIMULATOR_IPC.changed);

  passthrough(daemon, SIMULATOR_IPC.list, 'simulators.list');
  passthrough(daemon, SIMULATOR_IPC.boot, 'simulators.boot', (udid: string) => ({ udid }));
  passthrough(daemon, SIMULATOR_IPC.shutdown, 'simulators.shutdown', (udid: string) => ({ udid }));
  passthrough(daemon, SIMULATOR_IPC.tryLive, 'simulators.tryLive', (udid: string) => ({ udid }));
  // The daemon checks the input; the renderer never opens the stream host's socket itself.
  passthrough(daemon, SIMULATOR_IPC.input, 'simulators.input', (udid: string, input: SimulatorInput) => ({ udid, input }));
  passthrough(daemon, SIMULATOR_IPC.screenshot, 'simulators.screenshot', (udid: string) => ({ udid }));
  passthrough(daemon, SIMULATOR_IPC.putOnBoard, 'simulators.putOnBoard', (udid: string, sessionId: string) => ({ udid, sessionId }));
  passthrough(daemon, SIMULATOR_IPC.bringBack, 'simulators.bringBack', (udid: string, sessionId: string) => ({ udid, sessionId }));

  const holds = new SimulatorHolds();
  const watched = new WeakSet<WebContents>();
  const letGo = (window: number) => {
    for (const held of holds.closed(window)) void daemon.call('simulators.release', held).catch(() => undefined);
  };
  const watch = (sender: WebContents) => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const window = sender.id;
    sender.once('destroyed', () => letGo(window));
    // A reload drops the page's tiles without their letting go.
    sender.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) letGo(window);
    });
  };
  ipcMain.handle(SIMULATOR_IPC.stream, (event, udid: unknown, holder: unknown) => {
    if (typeof udid !== 'string' || typeof holder !== 'string') throw new Error('a stream wants a udid and a holder');
    watch(event.sender);
    return daemon.call('simulators.stream', { udid, holder: holds.hold(event.sender.id, udid, holder) });
  });
  ipcMain.handle(SIMULATOR_IPC.release, async (event, udid: unknown, holder: unknown) => {
    if (typeof udid !== 'string' || typeof holder !== 'string') throw new Error('a release wants a udid and a holder');
    await daemon.call('simulators.release', { udid, holder: holds.release(event.sender.id, udid, holder) });
  });
}
