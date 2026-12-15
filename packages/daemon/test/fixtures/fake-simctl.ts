// The fake `xcrun` and `xcode-select` the simulator tests run (see test/simulator-fakes.ts): they answer the few
// commands the daemon runs from a state file, with the real tools' output shapes, messages and exit codes, and log
// every call. Never touches a real simulator. The first argument says which tool this run is.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import type { FakeSimctlState } from '../simulator-fakes.ts';

const stateFile = process.env.FAKE_SIMCTL_STATE ?? '';
const [tool = '', ...args] = process.argv.slice(2);
appendFileSync(`${stateFile}.calls.jsonl`, `${JSON.stringify([tool, ...args])}\n`);
const state = JSON.parse(readFileSync(stateFile, 'utf8')) as FakeSimctlState;

const exit = (code: number, message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};

if (tool === 'xcode-select') {
  if (args[0] !== '-p') exit(1, 'xcode-select: error: unknown command');
  if (state.xcode === 'missing') {
    exit(2, 'xcode-select: error: unable to get active developer directory, use `sudo xcode-select --switch path/to/Xcode.app` to set one (or see `man xcode-select`)');
  }
  process.stdout.write(state.xcode === 'command-line-tools' ? '/Library/Developer/CommandLineTools\n' : '/Applications/Xcode.app/Contents/Developer\n');
  process.exit(0);
}

if (state.xcode !== 'installed') exit(72, `xcrun: error: unable to find utility "${args[0] ?? ''}", not a developer tool or in PATH`);
if (args[0] !== 'simctl') exit(72, `xcrun: error: unable to find utility "${args[0] ?? ''}", not a developer tool or in PATH`);
if (state.simctlFails !== undefined) exit(1, state.simctlFails);

const [command, udid = ''] = args.slice(1);
const device = state.devices.find((each) => each.udid === udid);
const save = () => writeFileSync(stateFile, JSON.stringify(state));
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Shows `device` in `during` for the command's delay, then in `after`, keeping what else changed meanwhile. */
const change = (delay: number | undefined, during: FakeSimctlState['devices'][number]['state'], after: typeof during) => {
  if (delay !== undefined) {
    device!.state = during;
    save();
    sleep(delay);
  }
  const now = JSON.parse(readFileSync(stateFile, 'utf8')) as FakeSimctlState;
  const changed = now.devices.find((each) => each.udid === udid);
  if (changed !== undefined) changed.state = after;
  writeFileSync(stateFile, JSON.stringify(now));
};

switch (command) {
  case 'list': {
    const devices: Record<string, unknown[]> = {};
    for (const each of state.devices) {
      (devices[each.runtime] ??= []).push({
        lastBootedAt: '2026-12-01T10:00:00Z',
        dataPath: `/tmp/fake-home/Library/Developer/CoreSimulator/Devices/${each.udid}/data`,
        logPath: `/tmp/fake-home/Library/Logs/CoreSimulator/${each.udid}`,
        udid: each.udid,
        isAvailable: each.isAvailable ?? true,
        deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
        state: each.state,
        name: each.name,
      });
    }
    if (state.delayMs?.list !== undefined) sleep(state.delayMs.list);
    process.stdout.write(`${JSON.stringify({ devicetypes: [], runtimes: state.runtimes, devices, pairs: {} }, null, 2)}\n`);
    break;
  }
  case 'boot':
    if (device === undefined) exit(148, `Invalid device: ${udid}`);
    else if (device.state === 'Booted' || device.state === 'Booting') {
      exit(149, `An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: ${device.state}`);
    } else change(state.delayMs?.boot, 'Booting', 'Booted');
    break;
  case 'shutdown':
    if (device === undefined) exit(148, `Invalid device: ${udid}`);
    else if (device.state === 'Shutdown' || device.state === 'Shutting Down') {
      exit(149, `An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to shutdown device in current state: ${device.state}`);
    } else change(state.delayMs?.shutdown, 'Shutting Down', 'Shutdown');
    break;
  case 'spawn':
    if (device === undefined) exit(148, `Invalid device: ${udid}`);
    else if (device.state !== 'Booted') exit(149, 'Unable to lookup in current state: Shutdown');
    else if (args.slice(3).join(' ') !== 'notifyutil -g com.apple.coredevice.dtuhidd.active') exit(1, 'An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=2)');
    else if (device.deviceHub === null) exit(1, 'notifyutil: unknown name');
    else process.stdout.write(`com.apple.coredevice.dtuhidd.active ${device.deviceHub === true ? 1 : 0}\n`);
    break;
  case 'io':
    // `io <udid> screenshot <path>`: a PNG's signature is enough of one.
    if (device === undefined) exit(148, `Invalid device: ${udid}`);
    else if (device.state !== 'Booted') exit(149, 'Unable to lookup in current state: Shutdown');
    else if (args[3] !== 'screenshot' || args[4] === undefined) exit(64, 'Unrecognized io operation');
    else {
      writeFileSync(args[4], Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      process.stdout.write(`Wrote screenshot to: ${args[4]}\n`);
    }
    break;
  default:
    exit(64, `Unrecognized subcommand: ${command ?? ''}`);
}
