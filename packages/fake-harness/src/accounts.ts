/**
 * An account of a fake CLI, as the real ones keep it: one per config folder (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). Its
 * state is a file of the fakes' own in that folder, read afresh each time, so a test can change it while a session runs.
 * It holds no sign-in, and is never named like a file a real CLI keeps one in.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from './hooks.ts';
import { realPath, refuseRealConfigDir } from './home-guard.ts';
import type { HarnessName } from './paths.ts';
import type { Invocation } from './session.ts';

/** The fakes' own file in a config folder: a `FakeAccount`, as JSON. */
export const ACCOUNT_FILE = '.fake-harness-account.json';

/** How a sign-in ends. `hangs` waits until it is stopped, as one whose browser page was closed. */
export type SignInOutcome = 'succeeds' | 'cancelled' | 'device-limit' | 'hangs';

export interface FakeAccount {
  /** Whether the folder is signed in. A sign-in that succeeds sets it. */
  signedIn?: boolean;
  /** How the next sign-ins to it end. Defaults to the run's (`signIn` in `fakeHarnessEnv`). */
  signIn?: SignInOutcome;
  /** Its plan usage, in its CLI's own shape. Defaults to the run's (`rateLimits` or `codexRateLimits` in `fakeHarnessEnv`). */
  rateLimits?: Record<string, unknown>;
  /** Its limit is reached: every turn fails as the `rate-limit` scenario's does. Defaults to false. */
  atLimit?: boolean;
}

/**
 * What each sign-in that ends exits with and says. The exit codes and the wording are placeholders: the real commands
 * haven't been measured. This table is the only place they are written.
 */
export const SIGN_IN_RESULTS: Record<HarnessName, Partial<Record<Exclude<SignInOutcome, 'hangs'>, { exitCode: number; says: string }>>> = {
  claude: {
    succeeds: { exitCode: 0, says: 'Signed in.' },
    cancelled: { exitCode: 1, says: 'Sign-in cancelled.' },
  },
  codex: {
    succeeds: { exitCode: 0, says: 'Signed in.' },
    cancelled: { exitCode: 1, says: 'Sign-in cancelled.' },
    // Only OpenAI limits how many accounts one device may use.
    'device-limit': { exitCode: 1, says: 'Sign-in failed: too many accounts on this device.' },
  },
};

const FOLDER_VARS: Record<HarnessName, string> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };

function firstFolder(harness: HarnessName, env: NodeJS.ProcessEnv): string {
  return join(env.HOME ?? homedir(), `.${harness}`);
}

/** The config folder `env` gives `harness`; throws, and records it, for one of the user's own. */
export function configFolder(harness: HarnessName, env: NodeJS.ProcessEnv): string {
  const folder = env[FOLDER_VARS[harness]] || firstFolder(harness, env);
  refuseRealConfigDir(harness, folder, env);
  return folder;
}

/** The state of the account in `folder`; empty for one no test or sign-in has touched. */
export function readAccount(folder: string): FakeAccount {
  const file = join(folder, ACCOUNT_FILE);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as FakeAccount;
  } catch {
    throw new ConfigError(`${file} is not valid JSON`);
  }
}

/** Changes the state of the account in `folder`, making the folder if need be; what `change` leaves out stays as it is. */
export function setFakeAccount(folder: string, change: FakeAccount, env: NodeJS.ProcessEnv = process.env): void {
  refuseRealConfigDir('account', folder, env);
  const account = { ...readAccount(folder), ...change };
  mkdirSync(folder, { recursive: true });
  // Put in place whole: a running session may read it at any moment.
  const file = join(folder, ACCOUNT_FILE);
  const written = `${file}.${process.pid}`;
  writeFileSync(written, `${JSON.stringify(account)}\n`);
  renameSync(written, file);
}

/**
 * Whether the CLI's folder is signed in: never with `FAKE_HARNESS_LOGGED_OUT=1`, whatever a sign-in did, else as its own
 * state says, else only the first account (the folder in the home), as a new folder starts signed out.
 */
export function isSignedIn(harness: HarnessName, env: NodeJS.ProcessEnv): boolean {
  const folder = configFolder(harness, env);
  if (env.FAKE_HARNESS_LOGGED_OUT === '1') return false;
  return readAccount(folder).signedIn ?? realPath(folder) === realPath(firstFolder(harness, env));
}

/** `claude auth login` or `codex login`: signs the CLI's folder in, or ends as its state or `FAKE_HARNESS_SIGN_IN` says. Opens nothing. */
export function signIn(harness: HarnessName, env: NodeJS.ProcessEnv): Invocation {
  const folder = configFolder(harness, env);
  const outcome = readAccount(folder).signIn ?? (env.FAKE_HARNESS_SIGN_IN || 'succeeds');
  if (outcome === 'hangs') return { reply: 'Waiting for you to sign in in your browser…', hangs: true };
  const results: Partial<Record<string, { exitCode: number; says: string }>> = SIGN_IN_RESULTS[harness];
  const result = results[outcome];
  if (result === undefined) throw new ConfigError(`unknown sign-in outcome "${outcome}" (expected one of ${[...Object.keys(results), 'hangs'].join(', ')})`);
  if (outcome === 'succeeds') setFakeAccount(folder, { signedIn: true }, env);
  return { reply: result.says, stream: result.exitCode === 0 ? 'stdout' : 'stderr', exitCode: result.exitCode };
}

/** The usage of the account in `folder`: its own, else the run's, which the variable named `runVar` holds as JSON; undefined with neither. */
export function rateLimitsOf(folder: string, env: NodeJS.ProcessEnv, runVar: string): Record<string, unknown> | undefined {
  const run = env[runVar];
  return readAccount(folder).rateLimits ?? (run ? (JSON.parse(run) as Record<string, unknown>) : undefined);
}
