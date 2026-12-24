import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_ERROR, zoneSnapshot, type ZoneSnapshot } from '../src/protocol.ts';
import { accountsOf, connectTestClient, startTestDaemon, tempDataDir } from './helpers.ts';

/** A fresh git repo named `name` with an `apps/web` folder, removed when the test ends. */
function tempRepo(name = 'monorepo'): string {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'ab-repo-')));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const repo = join(parent, name);
  mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
  execFileSync('git', ['init', '--quiet', repo]);
  return repo;
}

function tempPlainFolder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ab-plain-')));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const at = { x: 40, y: 80 };

describe('zones over the socket', () => {
  it('adds a git root as a repo zone named after the repo', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo('monorepo');

    const zone = await client.call('zone.add', { path: repo, ...at });

    expect(zone).toMatchObject({ kind: 'repo', repoRoot: repo, folder: '', name: 'monorepo', x: 40, y: 80 });
    expect(zone.width).toBeGreaterThan(0);
    expect(zone.height).toBeGreaterThan(0);
    expect(zone.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(await client.call('zone.list')).toEqual([zone]);
  });

  it('adds a folder inside a repo as a folder zone tied to that repo', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo('monorepo');

    const zone = await client.call('zone.add', { path: join(repo, 'apps', 'web'), ...at });

    expect(zone).toMatchObject({ kind: 'folder', repoRoot: repo, folder: 'apps/web', name: 'monorepo/apps/web' });
  });

  it('resolves a picked path through symlinks to the repo it lives in', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo();
    const link = join(tempPlainFolder(), 'link');
    execFileSync('ln', ['-s', join(repo, 'apps'), link]);

    const zone = await client.call('zone.add', { path: link, ...at });

    expect(zone).toMatchObject({ kind: 'folder', repoRoot: repo, folder: 'apps' });
  });

  it('adds a folder outside git as a group whose own folder it is', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const plain = tempPlainFolder();

    const zone = await client.call('zone.add', { path: plain, ...at });

    expect(zone).toMatchObject({ kind: 'unbound', repoRoot: null, groupFolder: plain, name: basename(plain) });
  });

  it('rejects a path that is missing or is not a folder', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo();
    writeFileSync(join(repo, 'README.md'), '');

    await expect(client.call('zone.add', { path: join(repo, 'nope'), ...at })).rejects.toThrow(/is not a folder/);
    await expect(client.call('zone.add', { path: join(repo, 'README.md'), ...at })).rejects.toThrow(
      /is not a folder/,
    );
  });

  it('rejects malformed params', async () => {
    const client = await connectTestClient(await startTestDaemon());

    await expect(client.call('zone.add', { path: 'relative/path', ...at })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
    await expect(client.call('zone.add', { path: tempRepo(), x: 'left' } as never)).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
  });

  it('allows two zones on the same repo, each its own zone with its own colour', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo();

    const whole = await client.call('zone.add', { path: repo, ...at });
    const web = await client.call('zone.add', { path: join(repo, 'apps', 'web'), x: 900, y: 80 });
    const again = await client.call('zone.add', { path: repo, x: 0, y: 900 });

    expect(new Set([whole.id, web.id, again.id]).size).toBe(3);
    expect(web.color).not.toBe(whole.color);
    expect((await client.call('zone.list')).map((zone) => zone.id)).toEqual([whole.id, web.id, again.id]);
  });

  it('moves and resizes a zone', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });

    const moved = await client.call('zone.update', { id: zone.id, x: -120.5, y: 300, width: 800, height: 500 });

    expect(moved).toEqual({ ...zone, x: -120.5, y: 300, width: 800, height: 500 });
    expect(await client.call('zone.list')).toEqual([moved]);
  });

  it('keeps whether the user sized a zone by hand, through a restart and undo, until it is resized otherwise or its layout changes', async () => {
    const dataDir = tempDataDir();
    const first = await startTestDaemon({ dataDir });
    const client = await connectTestClient(first);
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });
    expect(zone.sizedByHand).toBe(false);
    const layout = { x: zone.x, y: zone.y, width: 900, height: 700 };
    expect((await client.call('zone.update', { id: zone.id, ...layout, byHand: true })).sizedByHand).toBe(true);
    // Moved, not resized: it keeps the size the user gave it.
    expect((await client.call('zone.update', { id: zone.id, ...layout, x: 10 })).sizedByHand).toBe(true);
    await first.stop();

    const after = await connectTestClient(await startTestDaemon({ dataDir }));
    const kept = (await after.call('zone.list'))[0]!;
    expect(kept.sizedByHand).toBe(true);
    // Undo puts it back as it was.
    await after.call('zone.remove', { id: zone.id });
    expect((await after.call('zone.restore', zoneSnapshot(kept))).sizedByHand).toBe(true);
    // A size the user gave it was for the layout it had then.
    expect((await after.call('zone.configure', { id: zone.id, layoutMode: 'clusters' })).sizedByHand).toBe(false);
    await after.call('zone.update', { id: zone.id, ...layout, byHand: true });
    expect((await after.call('zone.configure', { id: zone.id, spacing: 'compact' })).sizedByHand).toBe(true);
    // Fitted by the board, it is no longer the user's.
    expect((await after.call('zone.update', { id: zone.id, ...layout, width: 600, byHand: false })).sizedByHand).toBe(false);
    await expect(after.call('zone.update', { id: zone.id, ...layout, byHand: 'yes' as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it("keeps what the user placed in its clusters for each cluster style on its own, through a restart, until it is cleared", async () => {
    const dataDir = tempDataDir();
    const first = await startTestDaemon({ dataDir });
    const client = await connectTestClient(first);
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });
    expect(zone.clusterPlaces).toEqual({ islands: { at: {}, slots: {}, order: {} }, grid: { at: {}, slots: {}, order: {} } });
    const islands = { at: { 'issue:ACME-1': { x: 300, y: 0, byHand: true }, 'agent:solo': { x: 0, y: 0 } }, slots: { 'issue:ACME-1': { impl: { u: 0, v: 0 }, rev: { u: 0.5, v: 1 } } }, order: {} };
    expect((await client.call('zone.placeClusters', { id: zone.id, style: 'islands', places: islands })).clusterPlaces.islands).toEqual(islands);
    const grid = { at: { 'issue:ACME-1': { x: 280, y: 0, byHand: true } }, slots: {}, order: { 'issue:ACME-1': ['rev', 'impl'] } };
    await client.call('zone.placeClusters', { id: zone.id, style: 'grid', places: grid });
    await first.stop();

    const after = await connectTestClient(await startTestDaemon({ dataDir }));
    expect((await after.call('zone.list'))[0]!.clusterPlaces).toEqual({ islands, grid });
    // Tidy clears one style's, and leaves the other's.
    expect((await after.call('zone.placeClusters', { id: zone.id, style: 'islands', places: null })).clusterPlaces).toEqual({ islands: { at: {}, slots: {}, order: {} }, grid });
    for (const places of ['all', { at: { a: { x: 'left', y: 0 } } }, { slots: { a: { t: { u: 0.25, v: 0 } } } }, { order: { a: [1] } }]) {
      await expect(after.call('zone.placeClusters', { id: zone.id, style: 'grid', places: places as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    }
    await expect(after.call('zone.placeClusters', { id: zone.id, style: 'stacks' as never, places: null })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
  });

  it('sets a zone\'s lanes area, keeps it inside the zone as it is resized, and clears it back to lanes that fill the zone', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });
    expect(zone.lanes).toBeNull();
    const layout = { x: zone.x, y: zone.y, width: 900, height: 600 };

    const laned = await client.call('zone.update', { id: zone.id, ...layout, lanes: { x: 40, y: 20, width: 500, height: 400 } });
    expect(laned.lanes).toEqual({ x: 40, y: 20, width: 500, height: 400 });
    // A resize that leaves out `lanes` keeps them.
    expect((await client.call('zone.update', { id: zone.id, ...layout, x: 10 })).lanes).toEqual(laned.lanes);
    // Shrunk under them, they are moved in and made to fit.
    const shrunk = await client.call('zone.update', { id: zone.id, ...layout, width: 450, height: 300 });
    expect(shrunk.lanes).toEqual({ x: 0, y: 0, width: 450, height: 300 });
    // Given reaching past it, they are kept inside.
    expect((await client.call('zone.update', { id: zone.id, ...layout, lanes: { x: 700, y: 0, width: 400, height: 100 } })).lanes).toEqual({ x: 500, y: 0, width: 400, height: 100 });
    expect((await client.call('zone.list'))[0]!.lanes).toEqual({ x: 500, y: 0, width: 400, height: 100 });

    // Removed and undone, it comes back with them.
    const kept = (await client.call('zone.list'))[0]!;
    await client.call('zone.remove', { id: zone.id });
    expect((await client.call('zone.restore', zoneSnapshot(kept))).lanes).toEqual({ x: 500, y: 0, width: 400, height: 100 });

    expect((await client.call('zone.update', { id: zone.id, ...layout, lanes: null })).lanes).toBeNull();
    for (const lanes of [{ x: 0, y: 0, width: 0, height: 100 }, { x: 0, y: 0, width: 100 }, 'all']) {
      await expect(client.call('zone.update', { id: zone.id, ...layout, lanes: lanes as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    }
  });

  it("turns Codex's hook-trust bypass off and on for a zone: on by default", async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });
    expect(zone.codexBypassHookTrust).toBe(true);

    const off = await client.call('zone.configure', { id: zone.id, codexBypassHookTrust: false });

    expect(off).toEqual({ ...zone, codexBypassHookTrust: false });
    expect(await client.call('zone.list')).toEqual([off]);
    expect(await client.call('zone.configure', { id: zone.id, codexBypassHookTrust: true })).toEqual(zone);
    await expect(client.call('zone.configure', { id: zone.id, codexBypassHookTrust: 'no' as never })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
    await expect(client.call('zone.configure', { id: 'missing', codexBypassHookTrust: true })).rejects.toThrow(/no zone missing/);
  });

  it('sets and clears a zone\'s gate command: none by default, and one that chains through the shell', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });
    expect(zone.gateCommand).toBeNull();

    const set = await client.call('zone.configure', { id: zone.id, gateCommand: '  pnpm check:local ' });

    expect(set).toEqual({ ...zone, gateCommand: 'pnpm check:local' });
    expect(await client.call('zone.configure', { id: zone.id, gateCommand: 'pnpm lint && pnpm test' })).toMatchObject({ gateCommand: 'pnpm lint && pnpm test' });
    expect(await client.call('zone.configure', { id: zone.id, gateCommand: '  ' })).toEqual(zone);
  });

  it("keeps a zone's spacing: a new zone takes the settings' default, roomy until it is changed", async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    expect(zone.spacing).toBe('roomy');

    const compact = await client.call('zone.configure', { id: zone.id, spacing: 'compact' });
    expect(compact).toEqual({ ...zone, spacing: 'compact' });
    expect(await client.call('zone.list')).toEqual([compact]);
    await expect(client.call('zone.configure', { id: zone.id, spacing: 'huge' as never })).rejects.toThrow(/spacing must be one of compact, normal, roomy/);

    await client.call('settings.set', { arrangeSpacing: 'normal' });
    expect((await client.call('zone.addUnbound', { name: 'Plans', x: 2000, y: 0 })).spacing).toBe('normal');
    // Changing the default leaves the zones there are as they were.
    expect((await client.call('zone.list')).find((each) => each.id === zone.id)?.spacing).toBe('compact');
  });

  it("keeps where an arrange places each kind of a zone's items: none chosen until set, each kind changed on its own", async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    expect(zone.placements).toEqual({});

    const sided = await client.call('zone.configure', { id: zone.id, placements: { notes: 'sidebar', clocks: 'stay' } });
    expect(sided).toEqual({ ...zone, placements: { notes: 'sidebar', clocks: 'stay' } });
    // A kind not given keeps what it had.
    const topped = await client.call('zone.configure', { id: zone.id, placements: { notes: 'top' } });
    expect(topped.placements).toEqual({ notes: 'top', clocks: 'stay' });
    expect((await client.call('zone.list'))[0]!.placements).toEqual({ notes: 'top', clocks: 'stay' });

    await expect(client.call('zone.configure', { id: zone.id, placements: { notes: 'away' } as never })).rejects.toThrow(/placements: notes must be one of cluster, sidebar, top, stay/);
    await expect(client.call('zone.configure', { id: zone.id, placements: { chairs: 'top' } as never })).rejects.toThrow(/placements: no kind chairs; give notes, files, clocks/);
  });

  it('keeps how a zone lays out what it holds: free until set, then shelves or clusters', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    expect(zone.layoutMode).toBe('free');

    const shelved = await client.call('zone.configure', { id: zone.id, layoutMode: 'shelves' });
    expect(shelved).toEqual({ ...zone, layoutMode: 'shelves' });
    expect((await client.call('zone.configure', { id: zone.id, layoutMode: 'clusters' })).layoutMode).toBe('clusters');
    expect((await client.call('zone.configure', { id: zone.id, layoutMode: 'free' })).layoutMode).toBe('free');
    await expect(client.call('zone.configure', { id: zone.id, layoutMode: 'grid' as never })).rejects.toThrow(/layoutMode must be one of free, shelves, clusters/);
    // A new zone is never shelved by default.
    expect((await client.call('zone.addUnbound', { name: 'Plans', x: 2000, y: 0 })).layoutMode).toBe('free');
  });

  it('renames and recolours a zone, either alone', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });

    const renamed = await client.call('zone.setLook', { id: zone.id, name: '  Strays ' });
    expect(renamed).toEqual({ ...zone, name: 'Strays' });
    const recoloured = await client.call('zone.setLook', { id: zone.id, color: '#12B886' });
    expect(recoloured).toEqual({ ...renamed, color: '#12b886' });
    expect(await client.call('zone.list')).toEqual([recoloured]);

    await expect(client.call('zone.setLook', { id: zone.id, name: ' ' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(client.call('zone.setLook', { id: zone.id, color: 'red' })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await expect(client.call('zone.setLook', { id: 'missing', name: 'x' })).rejects.toThrow(/no zone missing/);
  });

  it("trusts a repo zone's folder for new agents only when asked: off by default, kept by undo, never for a group", async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });
    expect(zone.trustsFolder).toBe(false);
    const on = await client.call('zone.configure', { id: zone.id, trustsFolder: true });
    expect(on).toEqual({ ...zone, trustsFolder: true });
    await expect(client.call('zone.configure', { id: zone.id, trustsFolder: 'yes' as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    await client.call('zone.remove', { id: zone.id });
    expect(await client.call('zone.restore', zoneSnapshot(on))).toMatchObject({ trustsFolder: true });

    const asked = await client.call('zone.add', { path: tempRepo(), ...at, trustsFolder: true });
    expect(asked.trustsFolder).toBe(true);
    const group = await client.call('zone.addUnbound', { name: 'Ideas', ...at, trustsFolder: true });
    expect(group.trustsFolder).toBe(false);
    const plain = await client.call('zone.add', { path: tempPlainFolder(), ...at, trustsFolder: true });
    expect(plain.trustsFolder).toBe(false);
  });

  it("trusts a folder only while its zone has a repo: unbinding, a failed bind elsewhere and a group all leave it off", async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at, trustsFolder: true });
    expect(zone.trustsFolder).toBe(true);

    // Unbound it trusts nothing, and the repo it is bound to next was never opted in.
    expect((await client.call('zone.unbind', { id: zone.id })).trustsFolder).toBe(false);
    const rebound = await client.call('zone.bind', { id: zone.id, as: 'repo', path: tempRepo('other') });
    expect(rebound).toMatchObject({ kind: 'repo', trustsFolder: false });

    // A group can't be opted in, and a snapshot of one is restored with it off.
    const group = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    await expect(client.call('zone.configure', { id: group.id, trustsFolder: true })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    const restored = await client.call('zone.restore', { ...zoneSnapshot(group), id: 'ideas-again', trustsFolder: true });
    expect(restored.trustsFolder).toBe(false);
    expect((await client.call('zone.configure', { id: group.id, trustsFolder: false })).trustsFolder).toBe(false);
  });

  it('restores a dissolved group under its own id with everything it had', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    await client.call('zone.setLook', { id: zone.id, color: '#12b886', fillOpacity: 12 });
    await client.call('zone.configure', { id: zone.id, boardMcp: false, codexBypassHookTrust: false, gateCommand: 'make check', spacing: 'compact', layoutMode: 'shelves' });
    const full = await client.call('zone.setDefaultRepo', { id: zone.id, path: tempRepo() });
    await client.call('zone.dissolve', { id: zone.id });
    expect(await client.call('zone.list')).toEqual([]);

    const { id, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker, defaultRepo, spacing, layoutMode } = full;
    const restored = await client.call('zone.restore', { id, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker, defaultRepo, spacing, layoutMode });

    expect(restored).toEqual({ ...full, createdAt: restored.createdAt });
    expect(await client.call('zone.list')).toEqual([restored]);
    await expect(client.call('zone.restore', { id, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker, defaultRepo })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
  });

  it('is on the first account of each CLI until it is put on another, and back on it when told', async () => {
    const dataDir = tempDataDir();
    const client = await connectTestClient(await startTestDaemon({ dataDir }));
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    expect(zone).toMatchObject({ claudeAccount: 'claude', codexAccount: 'codex' });

    const work = accountsOf(dataDir).add({ harness: 'claude', name: 'Work', folder: '/accounts/work' });
    expect(await client.call('zone.configure', { id: zone.id, claudeAccount: work.id })).toEqual({ ...zone, claudeAccount: work.id });
    expect(await client.call('zone.list')).toEqual([{ ...zone, claudeAccount: work.id }]);
    expect(await client.call('zone.configure', { id: zone.id, claudeAccount: 'claude' })).toEqual(zone);
  });

  it("refuses an account of the other CLI, an unknown one and a removed one, and changes nothing", async () => {
    const dataDir = tempDataDir();
    const client = await connectTestClient(await startTestDaemon({ dataDir }));
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const accounts = accountsOf(dataDir);
    const claude = accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/work' });
    const gone = accounts.add({ harness: 'codex', name: 'Old', folder: '/accounts/old' });
    accounts.remove(gone.id);

    for (const [settings, why] of [
      [{ codexAccount: claude.id }, /Work is a Claude account, not a Codex one/],
      [{ claudeAccount: 'codex' }, /Codex is a Codex account, not a Claude one/],
      [{ claudeAccount: 'nope' }, /no account nope/],
      [{ codexAccount: gone.id }, /Old has been removed/],
      [{ claudeAccount: claude.id, codexAccount: 'nope' }, /no account nope/],
    ] as const) {
      await expect(client.call('zone.configure', { id: zone.id, boardMcp: false, ...settings })).rejects.toMatchObject({
        code: RPC_ERROR.invalidParams,
        message: expect.stringMatching(why),
      });
    }
    expect(await client.call('zone.list')).toEqual([zone]);
  });

  it('starts new zones on the accounts marked for new projects, and leaves the others where they are', async () => {
    const dataDir = tempDataDir();
    const client = await connectTestClient(await startTestDaemon({ dataDir }));
    const before = await client.call('zone.addUnbound', { name: 'Before', ...at });
    const accounts = accountsOf(dataDir);
    const work = accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/work', newProjects: true });

    expect(await client.call('zone.addUnbound', { name: 'Ideas', ...at })).toMatchObject({ claudeAccount: work.id, codexAccount: 'codex' });
    expect(await client.call('zone.add', { path: tempRepo(), ...at })).toMatchObject({ claudeAccount: work.id, codexAccount: 'codex' });
    expect((await client.call('zone.list'))[0]).toEqual(before);

    accounts.remove(work.id);
    expect(await client.call('zone.addUnbound', { name: 'After', ...at })).toMatchObject({ claudeAccount: 'claude' });
  });

  it('brings both accounts of a deleted zone back, whichever new projects start on, and one removed since', async () => {
    const dataDir = tempDataDir();
    const client = await connectTestClient(await startTestDaemon({ dataDir }));
    const accounts = accountsOf(dataDir);
    const claude = accounts.add({ harness: 'claude', name: 'Work', folder: '/accounts/work' });
    const codex = accounts.add({ harness: 'codex', name: 'Work', folder: '/accounts/codex' });
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const kept = await client.call('zone.configure', { id: zone.id, claudeAccount: claude.id, codexAccount: codex.id });
    const plain = await client.call('zone.addUnbound', { name: 'Plain', ...at });
    accounts.add({ harness: 'claude', name: 'New', folder: '/accounts/new', newProjects: true });
    accounts.remove(codex.id);

    await client.call('zone.dissolve', { id: kept.id });
    await client.call('zone.dissolve', { id: plain.id });
    // The removed account is not swapped for another: its agents' starts say it has gone.
    expect(await client.call('zone.restore', zoneSnapshot(kept))).toMatchObject({ claudeAccount: claude.id, codexAccount: codex.id });
    // A snapshot from before zones had accounts is of a zone on the first ones.
    const older: ZoneSnapshot = { ...zoneSnapshot(plain), claudeAccount: undefined, codexAccount: undefined };
    expect(await client.call('zone.restore', older)).toMatchObject({ claudeAccount: 'claude', codexAccount: 'codex' });
    await client.call('zone.dissolve', { id: plain.id });
    await expect(client.call('zone.restore', { ...older, claudeAccount: codex.id })).rejects.toThrow(/not a Claude one/);
  });

  it('restores a deleted repo zone bound to its repo, and unbound if the repo has gone', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo('mine');
    const zone = await client.call('zone.add', { path: join(repo, 'apps', 'web'), ...at });
    await client.call('zone.dissolve', { id: zone.id });
    const snapshot = zoneSnapshot(zone);
    const { id } = zone;

    const restored = await client.call('zone.restore', snapshot);
    expect(restored).toEqual({ ...zone, createdAt: restored.createdAt });
    expect(restored).toMatchObject({ kind: 'folder', repoRoot: zone.repoRoot, folder: 'apps/web' });

    await client.call('zone.dissolve', { id });
    const gone = await client.call('zone.restore', { ...snapshot, repoRoot: join(tempPlainFolder(), 'gone') });
    expect(gone).toMatchObject({ kind: 'unbound', repoRoot: null, folder: '' });
  });

  it('restores a group without a default repo whose folder has gone, rather than failing', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const { id, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker } = zone;
    await client.call('zone.dissolve', { id });

    const restored = await client.call('zone.restore', {
      id, name, color, fillOpacity, x, y, width, height, codexBypassHookTrust, boardMcp, gateCommand, tracker,
      defaultRepo: join(tempPlainFolder(), 'gone'),
    });

    expect(restored.defaultRepo).toBeNull();
  });

  it("sets a zone's fill opacity, which starts at the theme's own and can be put back", async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    expect(zone.fillOpacity).toBeNull();

    const faint = await client.call('zone.setLook', { id: zone.id, fillOpacity: 0 });
    expect(faint).toEqual({ ...zone, fillOpacity: 0 });
    const strong = await client.call('zone.setLook', { id: zone.id, fillOpacity: 40, color: '#fd7e14' });
    expect(strong).toMatchObject({ fillOpacity: 40, color: '#fd7e14', name: 'Ideas' });
    expect(await client.call('zone.setLook', { id: zone.id, name: 'Strays' })).toMatchObject({ fillOpacity: 40 });
    expect(await client.call('zone.setLook', { id: zone.id, fillOpacity: null })).toMatchObject({ fillOpacity: null });

    for (const bad of [-2, 1, 42, 8.5, '8']) {
      await expect(client.call('zone.setLook', { id: zone.id, fillOpacity: bad as never })).rejects.toMatchObject({ code: RPC_ERROR.invalidParams });
    }
    await expect(client.call('zone.setLook', { id: 'missing', fillOpacity: 8 })).rejects.toThrow(/no zone missing/);
  });

  it('refuses to shrink a zone below the minimum size, or to update a zone that does not exist', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });

    await expect(client.call('zone.update', { id: zone.id, x: 0, y: 0, width: 0, height: 500 })).rejects.toMatchObject(
      { code: RPC_ERROR.invalidParams },
    );
    await expect(client.call('zone.update', { id: 'missing', x: 0, y: 0, width: 800, height: 500 })).rejects.toThrow(
      /no zone missing/,
    );
  });

  it('removes a zone', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.add', { path: tempRepo(), ...at });

    await client.call('zone.remove', { id: zone.id });

    expect(await client.call('zone.list')).toEqual([]);
  });

  it('refuses to remove a zone that does not exist, as update does', async () => {
    const client = await connectTestClient(await startTestDaemon());

    await expect(client.call('zone.remove', { id: 'missing' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: 'no zone missing',
    });
  });

  it('keeps zones and their layout across a daemon restart', async () => {
    const dataDir = tempDataDir();
    const repo = tempRepo();
    const first = await startTestDaemon({ dataDir });
    const before = await connectTestClient(first);
    const whole = await before.call('zone.add', { path: repo, ...at });
    const web = await before.call('zone.add', { path: join(repo, 'apps', 'web'), x: 900, y: 80 });
    const moved = await before.call('zone.update', { id: web.id, x: 1000, y: 200, width: 640, height: 420 });
    before.close();
    await first.stop();

    const after = await connectTestClient(await startTestDaemon({ dataDir }));

    expect(await after.call('zone.list')).toEqual([whole, moved]);
  });
});

/** Git's view of `repo`: its top level and the subjects of its commits, newest first. */
function gitLog(repo: string): { toplevel: string; subjects: string[] } {
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  return { toplevel: realpathSync(run('rev-parse', '--show-toplevel')), subjects: run('log', '--format=%s').split('\n') };
}

/** Writes an executable shell script. */
function script(path: string, body: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/**
 * Points the daemon's git at a temp global config for this test, never the real one. It has hooks from
 * `core.hooksPath` and from `init.templateDir` that fail, and a post-commit hook that leaves `marker` if it ever runs.
 */
function hostileGlobalConfig(): { marker: string } {
  const dir = tempPlainFolder();
  const marker = join(dir, 'post-commit-ran');
  script(join(dir, 'hooks', 'pre-commit'), 'echo "pre-commit: blocked" >&2; exit 1');
  script(join(dir, 'hooks', 'commit-msg'), 'echo "commit-msg: blocked" >&2; exit 1');
  script(join(dir, 'hooks', 'post-commit'), `touch '${marker}'`);
  script(join(dir, 'template', 'hooks', 'pre-commit'), 'exit 1');
  writeFileSync(join(dir, 'template', 'from-template'), '');
  const config = join(dir, 'gitconfig');
  writeFileSync(config, `[core]\n\thooksPath = ${join(dir, 'hooks')}\n[init]\n\ttemplateDir = ${join(dir, 'template')}\n`);
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  onTestFinished(() => void vi.unstubAllEnvs());
  return { marker };
}

describe('unbound zones', () => {
  it('adds a zone with only a name and a colour, bound to no repo', async () => {
    const client = await connectTestClient(await startTestDaemon());

    const zone = await client.call('zone.addUnbound', { name: '  Ideas ', color: '#12b886', ...at });

    expect(zone).toMatchObject({ kind: 'unbound', repoRoot: null, folder: '', name: 'Ideas', color: '#12b886', x: 40 });
    expect(await client.call('zone.list')).toEqual([zone]);
  });

  it('picks the least-used colour when none is given, and refuses a blank name or a malformed colour', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const first = await client.call('zone.addUnbound', { name: 'One', ...at });
    const second = await client.call('zone.addUnbound', { name: 'Two', ...at });
    expect(second.color).not.toBe(first.color);

    await expect(client.call('zone.addUnbound', { name: ' ', ...at })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
    await expect(client.call('zone.addUnbound', { name: 'Red', color: 'red', ...at })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
  });

  it('binds as a repo: a git root makes it a repo zone, a folder inside one a folder zone, keeping its name', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo('monorepo');
    const ideas = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const web = await client.call('zone.addUnbound', { name: 'Web', ...at });

    const boundIdeas = await client.call('zone.bind', { id: ideas.id, as: 'repo', path: repo });
    const boundWeb = await client.call('zone.bind', { id: web.id, as: 'repo', path: join(repo, 'apps', 'web') });

    expect(boundIdeas).toEqual({ ...ideas, kind: 'repo', repoRoot: repo, folder: '', groupFolder: null });
    expect(boundWeb).toEqual({ ...web, kind: 'folder', repoRoot: repo, folder: 'apps/web', groupFolder: null });
    expect(await client.call('zone.list')).toEqual([boundIdeas, boundWeb]);
  });

  it('refuses to bind to a folder outside git, leaving the zone unbound', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const plain = tempPlainFolder();
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });

    const error = await client.call('zone.bind', { id: zone.id, as: 'repo', path: plain }).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: RPC_ERROR.invalidParams, message: `${plain} is not inside a git repository` });
    expect(await client.call('zone.list')).toEqual([zone]);
  });

  it('opens an empty folder as a new project: a git repo with a first commit, so worktrees work', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const empty = tempPlainFolder();
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });

    const bound = await client.call('zone.bind', { id: zone.id, as: 'project', path: empty });

    expect(bound).toEqual({ ...zone, kind: 'repo', repoRoot: empty, folder: '', groupFolder: null });
    expect(gitLog(empty)).toEqual({ toplevel: empty, subjects: ['Initial commit'] });
  });

  it('opens a folder that does not exist yet as a new project, creating it', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const project = join(tempPlainFolder(), 'new-project');
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });

    const bound = await client.call('zone.bind', { id: zone.id, as: 'project', path: project });

    expect(bound).toMatchObject({ kind: 'repo', repoRoot: project });
    expect(gitLog(project).subjects).toEqual(['Initial commit']);
  });

  it('refuses to open a folder with files in it as a new project, touching nothing', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const full = tempPlainFolder();
    writeFileSync(join(full, 'notes.md'), '');
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });

    await expect(client.call('zone.bind', { id: zone.id, as: 'project', path: full })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: `${full} is not empty`,
    });
    expect(await client.call('zone.list')).toEqual([zone]);
    expect(() => execFileSync('git', ['-C', full, 'rev-parse'], { stdio: 'ignore' })).toThrow();
  });

  it("opens a new project without running the user's git hooks or templates", async () => {
    const { marker } = hostileGlobalConfig();
    const client = await connectTestClient(await startTestDaemon());
    const project = join(tempPlainFolder(), 'new-project');
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });

    const bound = await client.call('zone.bind', { id: zone.id, as: 'project', path: project });

    expect(bound).toMatchObject({ kind: 'repo', repoRoot: project });
    expect(gitLog(project).subjects).toEqual(['Initial commit']);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(project, '.git', 'from-template'))).toBe(false);
  });

  it('leaves nothing behind when it cannot make the first commit: no folder it made, no repo in one it found', async () => {
    // Git refuses to commit with a date it can't read, after it has made the repo.
    vi.stubEnv('GIT_AUTHOR_DATE', 'not a date');
    onTestFinished(() => void vi.unstubAllEnvs());
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const missing = join(tempPlainFolder(), 'new-project');
    const empty = tempPlainFolder();

    for (const path of [missing, empty]) {
      await expect(client.call('zone.bind', { id: zone.id, as: 'project', path })).rejects.toMatchObject({
        code: RPC_ERROR.invalidParams,
        message: expect.stringContaining(`can't make a git repo in ${path}`),
      });
    }

    expect(existsSync(missing)).toBe(false);
    expect(readdirSync(empty)).toEqual([]);
    expect(await client.call('zone.list')).toEqual([zone]);
  });

  it('binds to the first of two racing binds, and removes the project the other one made', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const missing = join(tempPlainFolder(), 'new-project');
    const empty = tempPlainFolder();

    const results = await Promise.allSettled([
      client.call('zone.bind', { id: zone.id, as: 'project', path: missing }),
      client.call('zone.bind', { id: zone.id, as: 'project', path: empty }),
    ]);

    const won = results.filter((result) => result.status === 'fulfilled');
    const lost = results.filter((result) => result.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]!.reason).toMatchObject({ code: RPC_ERROR.invalidParams, message: expect.stringMatching(/is already bound to/) });
    const winner = won[0]!.value.repoRoot!;
    expect(await client.call('zone.list')).toEqual([{ ...zone, kind: 'repo', repoRoot: winner, folder: '', groupFolder: null }]);
    expect(gitLog(winner).subjects).toEqual(['Initial commit']);
    if (winner === missing) expect(readdirSync(empty)).toEqual([]);
    else expect(existsSync(missing)).toBe(false);
  });

  it('binds one zone once when two binds race to the same folder, and keeps the repo the winner made', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const empty = tempPlainFolder();

    const [first, second] = await Promise.allSettled([
      client.call('zone.bind', { id: zone.id, as: 'project', path: empty }),
      client.call('zone.bind', { id: zone.id, as: 'project', path: empty }),
    ]);

    expect(first).toMatchObject({ status: 'fulfilled', value: { kind: 'repo', repoRoot: empty } });
    expect(second).toMatchObject({ status: 'rejected', reason: { message: `zone ${zone.id} is already bound to ${empty}` } });
    expect(gitLog(empty)).toEqual({ toplevel: empty, subjects: ['Initial commit'] });
  });

  it('opens one folder as a project for only one of two zones racing to it, and keeps its repo', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const one = await client.call('zone.addUnbound', { name: 'One', ...at });
    const two = await client.call('zone.addUnbound', { name: 'Two', ...at });
    const empty = tempPlainFolder();

    const [first, second] = await Promise.allSettled([
      client.call('zone.bind', { id: one.id, as: 'project', path: empty }),
      client.call('zone.bind', { id: two.id, as: 'project', path: empty }),
    ]);

    expect(first).toMatchObject({ status: 'fulfilled', value: { repoRoot: empty } });
    expect(second).toMatchObject({ status: 'rejected', reason: { message: `${empty} is not empty` } });
    expect(gitLog(empty)).toEqual({ toplevel: empty, subjects: ['Initial commit'] });
    expect((await client.call('zone.list')).map((zone) => zone.repoRoot)).toEqual([empty, null]);
  });

  it('removes the project it made for a zone that was removed while it was making it', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    const empty = tempPlainFolder();

    const [bind, remove] = await Promise.allSettled([
      client.call('zone.bind', { id: zone.id, as: 'project', path: empty }),
      client.call('zone.remove', { id: zone.id }),
    ]);

    expect(remove.status).toBe('fulfilled');
    expect(bind).toMatchObject({ status: 'rejected', reason: { message: expect.stringMatching(/no zone/) } });
    expect(readdirSync(empty)).toEqual([]);
    expect(await client.call('zone.list')).toEqual([]);
  });

  it('binds only once: a bound zone, an unknown zone and malformed params are refused', async () => {
    const client = await connectTestClient(await startTestDaemon());
    const repo = tempRepo();
    const bound = await client.call('zone.add', { path: repo, ...at });

    await expect(client.call('zone.bind', { id: bound.id, as: 'repo', path: repo })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: `zone ${bound.id} is already bound to ${repo}`,
    });
    await expect(client.call('zone.bind', { id: 'missing', as: 'repo', path: repo })).rejects.toThrow(/no zone missing/);
    const zone = await client.call('zone.addUnbound', { name: 'Ideas', ...at });
    await expect(client.call('zone.bind', { id: zone.id, as: 'nothing' as never, path: repo })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
    await expect(client.call('zone.bind', { id: zone.id, as: 'repo', path: 'relative' })).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
    });
  });

  it('keeps unbound zones across a daemon restart', async () => {
    const dataDir = tempDataDir();
    const first = await startTestDaemon({ dataDir });
    const before = await connectTestClient(first);
    const zone = await before.call('zone.addUnbound', { name: 'Ideas', ...at });
    before.close();
    await first.stop();

    const after = await connectTestClient(await startTestDaemon({ dataDir }));

    expect(await after.call('zone.list')).toEqual([zone]);
  });
});
