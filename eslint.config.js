import { globSync } from 'node:fs';
import { join } from 'node:path';
import js from '@eslint/js';
import { includeIgnoreFile } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/** The repo's `.gitignore`, and any an app has of its own. */
const gitignores = globSync(['.gitignore', 'apps/*/.gitignore'], { cwd: import.meta.dirname }).map((path) => join(import.meta.dirname, path));

export default tseslint.config(
  // What git leaves out is built or written by a tool, so nobody's to lint. Each file's patterns count from its own folder.
  ...includeIgnoreFile(gitignores, { gitignoreResolution: true }),
  { ignores: ['**/*.config.*.mjs'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    // `import { type A } from './a'` still loads './a' under verbatimModuleSyntax, but madge (`pnpm cycles`) counts it
    // as type-only: written `import type { A }`, it is type-only in both.
    rules: { '@typescript-eslint/no-import-type-side-effects': 'error' },
  },
  {
    files: ['apps/desktop/src/renderer/**', 'site/**'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // A hook after an early return, or in a branch, breaks a screen only once that path is taken, and types don't see it.
    files: ['apps/desktop/src/**'],
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error' },
  },
  {
    // Main answers only the app's own windows through the guard on ipcMain (main/ipc-guard.ts). A web contents' or a
    // frame's own `.ipc` would answer past it.
    files: ['apps/desktop/src/main/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.type='MemberExpression'][object.property.name='ipc'][property.name=/^(on|once|addListener|prependListener|prependOnceListener|handle|handleOnce)$/]",
          message: "Register IPC on ipcMain, which answers only the app's own windows (main/ipc-guard.ts), not on a web contents' or frame's own `.ipc`.",
        },
      ],
    },
  },
);
