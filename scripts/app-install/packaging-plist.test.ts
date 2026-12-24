// The plist library the Mac packaging tools read and write property lists with. They ask for 3.x, which recurses without
// limit on a crafted binary plist, so pnpm-workspace.yaml overrides it with 5.x, an ES module they still `require`.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const ROOT = join(import.meta.dirname, '../..');

/** `require` as the package `name` sees it, found from `from`. */
const requireIn = (from: NodeJS.Require, name: string) => createRequire(from.resolve(name));
const builder = requireIn(createRequire(join(ROOT, 'apps/desktop/package.json')), 'electron-builder');
const appBuilder = requireIn(builder, 'app-builder-lib');
const osxSign = requireIn(appBuilder, '@electron/osx-sign');

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packaging-plist-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const info = { CFBundleIdentifier: 'com.example.app', CFBundleName: 'A & <B>', LSMultipleInstancesProhibited: false, NSHighResolutionCapable: true, Count: 3, Types: [{ Name: 'x' }] };

describe('the Mac packaging tools’ plist', () => {
  it('is 5.0.1 or later everywhere in the lockfile', () => {
    const versions = [...readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8').matchAll(/^ {2}plist@(\d+)\.(\d+)\.(\d+)/gm)].map((m) => m.slice(1).map(Number));
    expect(versions.length).toBeGreaterThan(0);
    const older = versions.filter(([major, minor, patch]) => major! < 5 || (major === 5 && minor === 0 && patch! < 1));
    expect(older).toEqual([]);
  });

  it('writes and reads back an Info.plist as electron-builder does', async () => {
    const { savePlistFile, parsePlistFile } = appBuilder('./util/plist.js') as {
      savePlistFile(path: string, data: unknown): Promise<void>;
      parsePlistFile(path: string): Promise<unknown>;
    };
    const file = join(tempDir(), 'Info.plist');
    // electron-builder leaves keys it has no value for as undefined or null, which are not written.
    await savePlistFile(file, { ...info, Missing: undefined, Empty: null });
    expect(await parsePlistFile(file)).toStrictEqual(info);
  });

  it('fills in entitlements and the team ID as @electron/osx-sign does', async () => {
    const { preAutoEntitlements } = osxSign('./util-entitlements.js') as {
      preAutoEntitlements(opts: unknown, perFile: unknown, computed: unknown): Promise<string>;
    };
    const { parse, build } = osxSign('plist') as { parse(xml: string): Record<string, unknown>; build(value: unknown): string };
    const dir = tempDir();
    const app = join(dir, 'Example.app');
    mkdirSync(join(app, 'Contents'), { recursive: true });
    writeFileSync(join(app, 'Contents/Info.plist'), build(info));
    const entitlements = join(dir, 'entitlements.plist');
    writeFileSync(entitlements, build({ 'com.apple.security.app-sandbox': true }));

    const written = await preAutoEntitlements({ app, platform: 'darwin' }, { entitlements }, { identity: { name: 'Someone (TEAMID)' } });
    onTestFinished(() => rmSync(dirname(written), { recursive: true, force: true }));

    expect(parse(readFileSync(join(app, 'Contents/Info.plist'), 'utf8'))).toStrictEqual({ ...info, ElectronTeamID: 'TEAMID' });
    expect(parse(readFileSync(written, 'utf8'))['com.apple.security.application-groups']).toEqual(['TEAMID.com.example.app']);
  });
});
