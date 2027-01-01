import { defineConfig } from '@playwright/test';
import { cpus, loadavg } from 'node:os';
import { defaultWorkers, visualWorkers } from '../../scripts/e2e-lock/workers.ts';

const PERF = /board-perf\.spec\.ts/;
/**
 * The benchmarks, run only by hand: `pnpm bench:render`, `pnpm bench:agents`, the pan and zoom profile
 * (docs/research/pan-zoom.md), the frost behind a pop-up (`popup-frost-bench.spec.ts`) and characters changing on a busy
 * board (`characters-bench.spec.ts`).
 */
const BENCH = /(render|agents|pan-zoom|popup-frost|characters)-bench\.spec\.ts/;
const PACKAGED = /packaged\.spec\.ts/;
const VISUAL = /(^|\/)e2e\/visual\/[^/]+\.spec\.ts$/;
const README = /readme-screenshots\.spec\.ts/;
/** How many tests run at once: 4, 3 or 2 as the load average rises (see `defaultWorkers`), or `AGENT_BOARD_E2E_WORKERS`, a count or a share of the cores such as `50%`. */
function workers(): number | string {
  const value = process.env.AGENT_BOARD_E2E_WORKERS;
  if (value === undefined) return defaultWorkers(loadavg()[0]!, cpus().length);
  if (/^[1-9]\d*%?$/.test(value)) return value.endsWith('%') ? value : Number(value);
  throw new Error(`AGENT_BOARD_E2E_WORKERS is ${value}: give a count such as 2, or a share of the cores such as 50%`);
}

/** The folder of the visual shots' baselines, or the one `sh scripts/visual.sh fresh` takes new pictures into. */
const PICTURES = process.env.AGENT_BOARD_VISUAL_PICTURES ?? '{testDir}/visual.spec.ts-snapshots';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  // Four tests at once on a quiet machine, fewer as the load rises, not Playwright's default of half the cores: each
  // launches an Electron app and a daemon, and the load, not WindowServer, is what stalls the Mac when gates overlap. Five
  // were barely faster than four and drove the load past 20. `AGENT_BOARD_E2E_WORKERS` overrides it.
  workers: workers(),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  globalSetup: './e2e/global-setup.ts',
  projects: [
    { name: 'app', testIgnore: [PERF, BENCH, PACKAGED, VISUAL, README] },
    // Screenshots against per-platform baselines, run by `pnpm test:visual` and the visual steps of `pnpm check:local`.
    // One spec file per surface in e2e/visual/, so the shots run on several workers; the baselines stay in
    // e2e/visual.spec.ts-snapshots/, named as they were before the split. The shots launch Electron apps like the app project does.
    // The shots keep to 3 at once (see visualWorkers) unless AGENT_BOARD_E2E_WORKERS says otherwise.
    { name: 'visual', testMatch: VISUAL, workers: visualWorkers(process.env), snapshotPathTemplate: `${PICTURES}/{arg}{-projectName}{-snapshotSuffix}{ext}` },
    // The README's screenshots, written to docs/assets/screenshots by `pnpm readme:screenshots`; no test run takes them.
    { name: 'readme', testMatch: README },
    // Frame timings are only meaningful with no other app running, so the benchmark waits for the rest.
    { name: 'perf', testMatch: PERF, dependencies: ['app'] },
    // The benchmarks: no gate runs them.
    { name: 'bench', testMatch: BENCH },
    // The .app from `pnpm package`, run on its own by `pnpm test:e2e:packaged` (it needs packaging first).
    { name: 'packaged', testMatch: PACKAGED },
  ],
});
