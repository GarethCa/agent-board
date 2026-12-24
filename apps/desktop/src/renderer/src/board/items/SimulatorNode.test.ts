import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider, type NodeProps } from '@xyflow/react';
import { describe, expect, it, vi } from 'vitest';
import type { SimulatorDevice, SimulatorsState } from '@agent-board/daemon/protocol';

const heard = vi.hoisted(() => ({ simulators: null as unknown }));
vi.mock('./use-simulators', async (original) => ({ ...(await original<typeof import('./use-simulators')>()), useSimulators: () => heard.simulators, useOnScreen: () => true }));

import { ToastProvider } from '../../ui';
import type { ItemNodeType } from './items';
import { bringBackEntry, SimulatorNode } from './SimulatorNode';

const phone: SimulatorDevice = {
  udid: 'PHONE-1',
  name: 'iPhone 17 Pro',
  runtime: 'iOS 27.2',
  state: 'booted',
  stream: 'live',
  streamUrl: 'http://127.0.0.1:4000/helper/PHONE-1/stream.mjpeg',
  viewOnly: null,
  deviceHub: null,
  bootedHere: false,
};

/** The tile, drawn with `device` as the daemon lists it. */
function tile(device: object): string {
  heard.simulators = { xcode: 'installed', devices: [device as SimulatorDevice] } satisfies SimulatorsState;
  const item = { id: 'item-1', kind: 'simulator', data: { udid: phone.udid, deviceName: phone.name } };
  const props = { id: 'item-1', data: { item }, selected: false, dragging: false, width: 300, height: 600 } as unknown as NodeProps<ItemNodeType>;
  return renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(ToastProvider, null, createElement(SimulatorNode, props))));
}

/** `phone` as a daemon from before view only lists it. */
function fromOlderDaemon(stream: string): object {
  const old: Partial<SimulatorDevice> = { ...phone, streamUrl: stream === 'live' ? phone.streamUrl : null };
  delete old.viewOnly;
  return { ...old, stream };
}

describe('the simulator tile', () => {
  it('is drawn for a device from an older daemon, which says nothing of view only', () => {
    const broken = tile(fromOlderDaemon('broken'));
    expect(broken).toContain('iPhone 17 Pro');
    expect(broken).toContain('No screen');
    expect(broken).not.toMatch(/Connecting|View only/);
    expect(tile(fromOlderDaemon('off'))).toContain('iPhone 17 Pro');
    expect(tile(fromOlderDaemon('live'))).not.toMatch(/No screen|View only/);
  });

  it('says it is view only, and offers its live screen again', () => {
    const html = tile({ ...phone, stream: 'view-only', streamUrl: null, viewOnly: { why: 'stopped', stillAt: null } });
    expect(html).toContain('View only: screenshots.');
    expect(html).toContain('Try live again');
  });

  it('goes back into its pop-up from its menu, and not while its device is off, which says why', () => {
    expect(bringBackEntry('ACME-726', true, () => {})).toMatchObject({ disabled: false, detail: "Into ACME-726's pop-up" });
    expect(bringBackEntry('ACME-726', false, () => {})).toMatchObject({ disabled: true, detail: 'Boot it first' });
  });
});
