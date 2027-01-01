import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { BuildInfo } from '@agent-board/daemon/protocol';

/**
 * The commit being built, with `-dirty` when tracked files have changes, so a build names what it was built from.
 * Untracked files don't count: Vite writes one beside this config while it loads it. A build from a copy with no git
 * (a Linux build in a container) is told it by `AGENT_BOARD_BUILD_SHA` and `AGENT_BOARD_BUILD_DATE`.
 */
function buildInfo(): BuildInfo {
  const { AGENT_BOARD_BUILD_SHA: givenSha, AGENT_BOARD_BUILD_DATE: givenDate = '' } = process.env;
  if (givenSha) return { sha: givenSha, date: givenDate };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
  try {
    const [sha = 'unknown', date = ''] = git('log', '-1', '--format=%h%n%cI').split('\n');
    return { sha: git('status', '--porcelain', '--untracked-files=no') === '' ? sha : `${sha}-dirty`, date };
  } catch {
    return { sha: 'unknown', date: '' };
  }
}

export default defineConfig({
  main: {
    // The app and the daemon it starts both report this build (src/main/build.ts).
    define: { __AGENT_BOARD_BUILD__: JSON.stringify(buildInfo()) },
    build: {
      rollupOptions: {
        // `daemon` is `agent-board daemon`, run by the same Electron binary as Node (ADR-0002).
        input: { index: 'src/main/index.ts', daemon: 'src/main/daemon.ts' },
      },
    },
  },
  preload: {
    build: {
      // Sandboxed preloads cannot be ES modules.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    plugins: [react()],
    // Mermaid's other layout is under the Eclipse licence, and isn't shipped.
    resolve: { alias: { 'elkjs/lib/elk.bundled.js': join(import.meta.dirname, 'src/renderer/src/mermaid-page/no-elk.ts') } },
    // `mermaid` is the hidden page that draws Mermaid (src/main/mermaid-page.ts): nothing of it is in the app's own.
    build: {
      rollupOptions: { input: { index: 'src/renderer/index.html', mermaid: 'src/renderer/mermaid.html' } },
      // A font is always a file: an exported whiteboard takes the ones its text uses from there (whiteboard/export/fonts.ts).
      assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined),
    },
  },
});
