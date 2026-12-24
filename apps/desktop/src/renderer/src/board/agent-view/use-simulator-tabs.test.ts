import { describe, expect, it } from 'vitest';
import type { SimulatorDevice, SimulatorsState } from '@agent-board/daemon/protocol';
import type { StripTab } from '../../session/TabStrip';
import { simulatorTabs } from './use-simulator-tabs';

const tab = (id: string): StripTab => ({ id, label: id, closable: true, closeHint: 'Close' });
const simulators = (state: SimulatorDevice['state']): SimulatorsState => ({
  xcode: 'installed',
  devices: [{ udid: 'pro', name: 'iPhone 17 Pro', runtime: 'iOS 26.1', state } as SimulatorDevice],
});
const ids = (tabs: { simulators: StripTab[]; shells: StripTab[] }) => [tabs.simulators.map((each) => each.id), tabs.shells.map((each) => each.id)];
const kept = [{ kind: 'simulator' as const, udid: 'pro' }];

describe("a pop-up's simulator tabs", () => {
  it("are its own agent's body's while that shows, apart from its shells", () => {
    expect(ids(simulatorTabs([tab('shell-1'), tab('simulator:pro')], true, [], simulators('booted')))).toEqual([['simulator:pro'], ['shell-1']]);
    // One it closed goes at once, before the daemon has said so.
    expect(ids(simulatorTabs([], true, kept, simulators('booted')))).toEqual([[], []]);
  });

  it("stay while a helper's body shows, beside the helper's shells, for as long as the device is on", () => {
    const shown = simulatorTabs([tab('shell-2')], false, kept, simulators('booted'));
    expect(ids(shown)).toEqual([['simulator:pro'], ['shell-2']]);
    expect(shown.simulators[0]).toMatchObject({ label: 'iPhone 17 Pro', live: true });
    expect(ids(simulatorTabs([], false, kept, simulators('shutdown')))).toEqual([[], []]);
  });

  it('stay, dimmed, while their devices are on the board, even once those are off', () => {
    const [away] = simulatorTabs([], false, kept, simulators('booted'), ['pro']).simulators;
    expect(away).toMatchObject({ id: 'simulator:pro', away: true, live: false });
    expect(ids(simulatorTabs([], false, kept, simulators('shutdown'), ['pro']))).toEqual([['simulator:pro'], []]);
  });

  it('say their iOS versions where two have one name', () => {
    const { devices } = simulators('booted');
    const two: SimulatorsState = { xcode: 'installed', devices: [...devices, { ...devices[0]!, udid: 'older', runtime: 'iOS 18.6' }] };
    const shown = simulatorTabs([], false, [...kept, { kind: 'simulator', udid: 'older' }], two);
    expect(shown.simulators.map((each) => each.label)).toEqual(['iPhone 17 Pro · iOS 26.1', 'iPhone 17 Pro · iOS 18.6']);
  });
});
