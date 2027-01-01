/** `sh scripts/visual.sh fresh` takes its pictures into the folder the Playwright config gives the shots, which must never be the baselines'. */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { missingBaselines } from '../../apps/desktop/e2e/visual/missing-baselines.ts';
import { scrubPlaywrightEnv } from '../../packages/fake-harness/src/board-guard.ts';

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ab-fresh-')));
  for (const folder of ['scripts', 'bin']) mkdirSync(join(root, folder));
  copyFileSync(join(import.meta.dirname, '../visual.sh'), join(root, 'scripts/visual.sh'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  rmSync(root, { recursive: true, force: true });
});

/** Runs a copy of visual.sh in a folder of its own, with stand-ins for pnpm, which exits with `status`, and node: each says what it was given. `left` is a pictures folder left in the shell. */
function visual(mode: string, status = 0, left?: string) {
  for (const [name, exit] of [['pnpm', status], ['node', 0]] as const) {
    const path = join(root, 'bin', name);
    writeFileSync(path, `#!/bin/sh\necho "${name} $*"\necho "pictures=\${AGENT_BOARD_VISUAL_PICTURES:-}"\nexit ${exit}\n`);
    chmodSync(path, 0o755);
  }
  const ran = spawnSync('sh', [join(root, 'scripts/visual.sh'), mode], { env: { ...process.env, AGENT_BOARD_VISUAL_PICTURES: left, DISPLAY: ':0', PATH: `${join(root, 'bin')}:/usr/bin:/bin` }, encoding: 'utf8' });
  return { status: ran.status, said: ran.stdout.trim().split('\n') };
}

/** Where the visual shots are kept, with the environment as it is. */
async function kept(): Promise<string> {
  vi.resetModules();
  const { default: config } = await import('../../apps/desktop/playwright.config.ts');
  return dirname(config.projects!.find(({ name }) => name === 'visual')!.snapshotPathTemplate!);
}

const PICTURES = 'apps/desktop/test-results-visual/pictures';

it('takes its pictures into a folder of their own, by the variable the config reads, and lists them from there', async () => {
  const pictures = join(root, PICTURES);
  const { status, said } = visual('fresh');
  expect(status).toBe(0);
  expect(said).toEqual([
    'pnpm --filter @agent-board/desktop test:visual --update-snapshots=missing --output test-results-visual',
    `pictures=${pictures}`,
    `node scripts/stale-baselines/main.ts ${pictures}`,
    `pictures=${pictures}`,
  ]);
  // Playwright's workers read the config again, after the run's own setup has cleaned the environment.
  vi.stubEnv('AGENT_BOARD_VISUAL_PICTURES', scrubPlaywrightEnv({ AGENT_BOARD_VISUAL_PICTURES: pictures }).AGENT_BOARD_VISUAL_PICTURES);
  expect(await kept()).toBe(pictures);
});

it("has Playwright's own setup keep the folder for its workers", () => {
  const setup = readFileSync(join(import.meta.dirname, '../../apps/desktop/e2e/global-setup.ts'), 'utf8');
  expect(setup).toMatch(/^ {2}scrubPlaywrightEnv\(\);$/m);
  expect(setup).not.toContain('scrubBoardEnv');
});

it("drops an earlier run's pictures first, and keeps a failed run's status", () => {
  mkdirSync(join(root, PICTURES), { recursive: true });
  writeFileSync(join(root, PICTURES, 'old-visual-darwin.png'), '');
  expect(visual('fresh', 3).status).toBe(3);
  expect(existsSync(join(root, PICTURES))).toBe(false);
});

it('leaves check to the baselines, with its own status', async () => {
  expect(visual('check', 3)).toEqual({ status: 3, said: ['pnpm --filter @agent-board/desktop test:visual', 'pictures='] });
  vi.stubEnv('AGENT_BOARD_VISUAL_PICTURES', undefined);
  expect(await kept()).toBe('{testDir}/visual.spec.ts-snapshots');
});

it('leaves check and update to the baselines whatever folder is left in the shell', () => {
  expect(visual('check', 0, '/left').said).toContain('pictures=');
  expect(visual('update', 0, '/left').said).toContain('pictures=');
});

it("lets a shot with no baseline yet be taken with its test's others, only by a run with a folder of its own", () => {
  vi.stubEnv('AGENT_BOARD_VISUAL_PICTURES', undefined);
  expect(missingBaselines(['made-up'], 'missing')).toEqual(['made-up']);
  expect(missingBaselines(['made-up'], 'all')).toEqual([]);
  vi.stubEnv('AGENT_BOARD_VISUAL_PICTURES', '/pictures');
  expect(missingBaselines(['made-up'], 'missing')).toEqual([]);
});
