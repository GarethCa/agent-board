import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import xtermHeadless from '@xterm/headless';
import xtermGraphemes from '@xterm/addon-unicode-graphemes';
import { eraseAboveSafely } from './erase-above.ts';
import { BOARD_SESSION_ENV, BOARD_SOCKET_ENV, BOARD_TOKEN_ENV, BOARD_ZONE_ENV } from './board-env.ts';
import { HOOK_TOKEN_ENV, HOOK_URL_ENV } from './hook-forwarder.ts';
import { isDirectory } from './quiet-files.ts';
import { hashToken, newToken } from './tokens.ts';
import { createCwdLookup } from './cwd-lookup.ts';
import { foregroundOf, harnessOfProgram, type Foreground } from './foreground.ts';
import { lastExitStatus, shellIntegrationEnv } from './shell-integration.ts';
import { processCwd } from './process-cwd.ts';
import { serializerOf, type ScreenSerializer } from './screen-serializer.ts';
import { watchLeftScreen, type LeftScreen, type SavedScreen } from './left-screen.ts';
export type { SavedScreen };
import {
  RPC_ERROR,
  SCROLLBACK_LINES,
  type CreateShellParams,
  type DaemonEvent,
  type Harness,
  type SessionInfo,
  type TerminalSize,
} from './protocol.ts';
import { RpcMethodError } from './rpc.ts';
import type { TerminalBackend, TerminalExit } from './terminal-backend.ts';
import { createSizeVotes, type SizeVotes } from './terminal-sizing.ts';
import { oneLine } from './text-words.ts';
import { utf8Locale, withUtf8Language } from './utf8-language.ts';

/**
 * Longest piece of a snapshot sent in one event, in UTF-16 code units. JSON escapes each control character in six
 * bytes, so even a snapshot made of nothing else stays well under the protocol's line cap.
 */
const SNAPSHOT_CHUNK_LENGTH = 1024 * 1024;

/**
 * How far a subscriber may fall behind (bytes written to it but not yet delivered, beyond what its snapshot left)
 * before it stops getting output. Once it catches up it gets a fresh snapshot instead of what it missed.
 */
export const SUBSCRIBER_HIGH_WATER_BYTES = 4 * 1024 * 1024;

/** Output the headless model may have waiting to parse before the PTY is paused, and resumed. */
const MODEL_HIGH_WATER = 1024 * 1024;
const MODEL_LOW_WATER = 256 * 1024;

/** How long `kill` waits after SIGHUP before it sends SIGKILL, by default. */
const KILL_GRACE_MS = 3_000;

/**
 * How long a session's output must go quiet before its screen is saved (and a shell's folder looked up), by default.
 * Serializing a full scrollback takes tens of milliseconds of the daemon's one thread, so it is not done on every burst.
 */
const SAVE_QUIET_MS = 2_000;

/** The longest a session that never goes quiet waits for its screen to be saved, by default. */
const SAVE_MAX_WAIT_MS = 20_000;

/** The size an ended session's saved screen is shown at when nothing better is known. */
const DEFAULT_SIZE: TerminalSize = { cols: 80, rows: 24 };

/** Where a session's events go: one per client connection. */
export interface SessionSubscriber {
  send(event: DaemonEvent): void;
  /** From now on, of what the daemon tells everyone, this connection hears only that a session ended. */
  hearStreamsOnly?(): void;
  /** Bytes sent to the subscriber that it has not taken yet. */
  backlog(): number;
  /** Calls `callback` once the subscriber has taken everything sent to it. */
  whenDrained(callback: () => void): void;
  /**
   * How this connection's resizes count (see `SessionHost.resize`): `always`, as a local client's do (the default);
   * `afterTyping`, only once it has typed into the session; or `never`, refused, for a client that may only watch.
   */
  resizes?: 'always' | 'afterTyping' | 'never';
}

/** How a live shell session is doing: see `SessionHost.shellState`. */
export interface ShellState {
  busy: boolean;
  ports: number[];
  /** The agent harness in the foreground (`claude` or `codex`), else null. */
  harness: Harness | null;
  lastStatus: number | undefined;
}

export interface SessionHostOptions {
  db: DatabaseSync;
  backend: TerminalBackend;
  /** The shell a shell session runs, and its arguments. */
  shell: string;
  shellArgs: string[];
  /** Where a shell session starts when it is given no `cwd`: `os.homedir()` by default. */
  homeDir?: string;
  /** Sends an event to every client. */
  broadcast(event: DaemonEvent): void;
  log(message: string): void;
  killGraceMs?: number;
  /** Called when a session's process has exited and its row is marked ended, before clients hear of it. */
  onExit?(session: SessionInfo): void;
  /** Called once a session is live (its row marked running), whether new, resumed or relaunched. */
  onStart?(sessionId: string): void;
  /** Called as a session's process prints something. */
  onOutput?(sessionId: string): void;
  /**
   * Where each session's screen and scrollback are saved, so an ended session still shows its last output, after a
   * restart too. Nothing is saved without it.
   */
  scrollbackDir?: string;
  /** How long output must go quiet before the screen is saved: `SAVE_QUIET_MS` by default. */
  saveQuietMs?: number;
  /** The longest output that never goes quiet waits for a save: `SAVE_MAX_WAIT_MS` by default. */
  saveMaxWaitMs?: number;
  /** The longest piece of a snapshot sent in one event: `SNAPSHOT_CHUNK_LENGTH` by default (tests shorten it). */
  snapshotChunkLength?: number;
  /** Finds a process's working directory, where a shell session last was: `processCwd` by default. */
  processCwd?(pid: number): Promise<string | undefined>;
  /** Called when a shell session is found in another folder than it was last seen in. */
  onCwd?(sessionId: string): void;
  /** What a shell's process is running, and the ports it listens on: `foregroundOf` by default. */
  foreground?(pid: number): Promise<Foreground>;
  /** Where each agent harness is (absolute): a shell's foreground program counts as one only if it is that file. */
  harnessPath?(harness: Harness): string | undefined;
  /** Called when a shell session's `SessionHost.shellState` changes: a command started or ended, a port opened, a command failed. */
  onShellState?(sessionId: string): void;
  /**
   * Where the shell integration's files go (`shell-integration.ts`), which has a shell say how each command went. No
   * integration without it.
   */
  shellIntegrationDir?: string;
  /**
   * Hands every session the board env (ADR-0010): the daemon's socket, a board token of its own, its zone, and the
   * `agent-board` CLI's folder first on its PATH. None without it.
   */
  board?: { socketPath: string; cliDir: string };
}

/** A session to start: a process in a terminal, and what its row records. */
export interface SessionSpec extends TerminalSize {
  id: string;
  harness: Harness | null;
  command: string;
  args: string[];
  /** Absolute; must exist. */
  cwd: string;
  env: Record<string, string>;
  /** SHA-256 of the token its hooks authenticate with. */
  hookTokenSha256: string;
  /** Output the session's terminal shows before its process's own, e.g. the scrollback of a pane it restores. */
  restore?: string;
  /** The zone its tile is in as it starts, for its board env; null or absent for none. */
  zoneId?: string | null;
}

/**
 * A subscriber's attachment to one session:
 * - `pending`: waiting for its snapshot; output is queued until the snapshot goes out.
 * - `ready`: gets output as it comes, until its backlog passes `limit`.
 * - `behind`: output is dropped until the subscriber drains, then it is sent a fresh snapshot.
 */
type Attachment =
  | { state: 'pending'; queue: DaemonEvent[]; queuedLength: number }
  | { state: 'ready'; limit: number }
  | { state: 'behind' };

interface LiveSession {
  info: SessionInfo;
  /** A headless terminal fed the session's output, so a reattaching client gets its screen and scrollback. */
  model: xtermHeadless.Terminal;
  serializer: ScreenSerializer;
  attachments: Map<SessionSubscriber, Attachment>;
  /** Who of the clients viewing it sets its size: the one that used it last. */
  sizeVotes: SizeVotes<SessionSubscriber>;
  exited: Promise<SessionInfo>;
  /** Set while a save of its screen is due. */
  saveTimer?: NodeJS.Timeout;
  /** When output first came since the last save, and when it last came: what the save waits on. */
  unsavedSince?: number;
  lastOutputAt?: number;
  /** A shell's folder, as last found. */
  lastCwd?: string;
  /** What a shell was running when its output last went quiet. */
  foreground?: Foreground;
  /** The exit status of a shell's last command, as its integration reported at its prompt. */
  lastStatus?: number;
  /** An agent's full-screen harness's screen, as it last left it: what it showed, should it be exiting. */
  leftScreen?: LeftScreen;
}

export interface SessionHost {
  /**
   * Starts a shell session: a new one, or with `id`, an ended one again (a pane being resumed), showing `restore`
   * above its new output.
   */
  createShell(params: CreateShellParams & { id?: string; restore?: string; zoneId?: string | null }): SessionInfo;
  /**
   * Starts a session and records it. A session that has ended may be started again under its id, e.g. to relaunch an
   * agent: its row is reused, live again. Throws if the process can't be started, or the id is still live.
   */
  start(spec: SessionSpec): SessionInfo;
  list(): SessionInfo[];
  /**
   * Sends the subscriber a snapshot of the session, then its output as it comes. A session that has ended sends its
   * saved screen, if any, and then `session.exited`. Throws for a session it has no record of.
   */
  attach(sessionId: string, subscriber: SessionSubscriber): void;
  detach(sessionId: string, subscriber: SessionSubscriber): void;
  /** Detaches the subscriber from every session, e.g. when its connection closes. */
  detachAll(subscriber: SessionSubscriber): void;
  /** Writes to the session's terminal. Written `by` a client, it makes that client the terminal's latest user. */
  write(sessionId: string, data: string, by?: SessionSubscriber): void;
  /**
   * Resizes the session's terminal, as asked `by` a client. The size it takes is the one its latest user last asked for
   * (`createSizeVotes`). How a client's resize counts is its `resizes`: a local client's makes it the latest user, an
   * `afterTyping` one's only once it has typed into the session, and a `never` one's is refused. A client's say ends as
   * it detaches.
   */
  resize(sessionId: string, size: TerminalSize, by: SessionSubscriber): void;
  /**
   * While an ended session finishes its exit (its last screen being saved), what resolves once it has: until then it
   * can't be started again under its id. Undefined for a live session, and for one all gone.
   */
  ending(sessionId: string): Promise<SessionInfo> | undefined;
  /**
   * Ends the session (SIGHUP, then SIGKILL after a grace period) and resolves once it has exited. A session that is
   * already exiting resolves the same way. `why` says what had the daemon end it, for the log line of its exit.
   */
  kill(sessionId: string, why: string): Promise<SessionInfo>;
  /**
   * Ends every session. `stoppedByRestart` when the daemon is going away (shutting down, perhaps for a reboot), not
   * the user: the sessions are marked stopped by restart, so the app offers to resume them. From then on the host
   * starts nothing (an ended agent's fallback shell, a pane resumed late: each throws), and it resolves once every
   * session, those already exiting too, has finished: no terminal the host started outlives it.
   */
  killAll(options: { stoppedByRestart: boolean }): Promise<void>;
  /** Deletes the session's saved screen, once nothing will show it again. */
  forget(sessionId: string): void;
  /** What the session's terminal is running now, read fresh; null for one that has ended. */
  foregroundNow(sessionId: string): Promise<Foreground | null>;
  /** The harness in the shell's foreground now, read fresh rather than as of the last quiet save. */
  shellHarnessNow(sessionId: string): Promise<Harness | null>;
  /**
   * How a live shell session is doing: whether it was running a command when its output last went quiet, the
   * ports that command listens on, and the exit status of its last command if its shell reports it. Nothing for an
   * agent's session or an ended one.
   */
  shellState(sessionId: string): ShellState;
  /**
   * The folder the session's process is in now: looked up, with lookups for one session shared, for a live
   * one; else where it was last seen, or started. Throws for a session it has no record of.
   */
  folderOf(sessionId: string): Promise<string>;
  /** What the session's terminal last showed, as saved: its scrollback and screen, serialized, and its size. */
  savedScreen(sessionId: string): SavedScreen | undefined;
  /**
   * The last line with text on the session's screen, once what it printed so far is parsed, less the box drawing a TUI
   * frames it with: null for none, or for a session that is no longer live.
   */
  screenLine(sessionId: string): Promise<string | null>;
  /**
   * The lines on the session's screen, top to bottom, once what it printed so far is parsed, less the box drawing a TUI
   * frames them with: null for a session that is no longer live.
   */
  screenLines(sessionId: string): Promise<string[] | null>;
  /** The live session holding the board token, if any (ADR-0010). */
  sessionForBoardToken(token: string): string | undefined;
}

/**
 * Marks sessions the database still has live as ended, and stopped by restart, for this start to bring back. Run at
 * daemon start: they belong to a daemon that died (or a machine that went down), and their PTYs went with it. Returns
 * how many there were.
 */
export function reconcileLostSessions(db: DatabaseSync): number {
  const lost = db
    .prepare('UPDATE sessions SET ended_at = ?, stopped_by_restart = 1, resume_at_start = 1 WHERE ended_at IS NULL')
    .run(new Date().toISOString());
  return Number(lost.changes);
}

interface SessionRow {
  id: string;
  harness: Harness | null;
  cwd: string;
  created_at: string;
  ended_at: string | null;
  exit_code: number | null;
  stopped_by_restart: number;
}

/**
 * Owns the daemon's sessions (ADR-0002): starts their processes on the terminal backend, records them in the
 * database, keeps a headless terminal per session for reattach, and streams output to attached clients.
 */
export function createSessionHost(options: SessionHostOptions): SessionHost {
  const { db, backend } = options;
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  const snapshotChunkLength = options.snapshotChunkLength ?? SNAPSHOT_CHUNK_LENGTH;
  const sessions = new Map<string, LiveSession>();
  /** Sessions whose process has exited but whose exit is still being delivered. */
  const exiting = new Map<string, LiveSession>();
  const upsert = db.prepare(
    `INSERT INTO sessions (id, harness, hook_token_sha256, cwd, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET harness = excluded.harness, hook_token_sha256 = excluded.hook_token_sha256,
       cwd = excluded.cwd, created_at = excluded.created_at, ended_at = NULL, exit_code = NULL, stopped_by_restart = 0,
       resume_at_start = 0`,
  );
  // A session its daemon's shutdown stopped is the next start's to bring back (`resume_at_start`).
  const markEnded = db.prepare('UPDATE sessions SET ended_at = ?1, exit_code = ?2, stopped_by_restart = ?3, resume_at_start = ?3 WHERE id = ?4');
  const selectRow = db.prepare(
    'SELECT id, harness, cwd, created_at, ended_at, exit_code, stopped_by_restart FROM sessions WHERE id = ?',
  );
  const updateLastCwd = db.prepare('UPDATE sessions SET last_cwd = ? WHERE id = ?');
  const saveQuietMs = options.saveQuietMs ?? SAVE_QUIET_MS;
  const saveMaxWaitMs = options.saveMaxWaitMs ?? SAVE_MAX_WAIT_MS;
  const lookupCwd = createCwdLookup({ find: options.processCwd ?? processCwd });
  const findForeground = async (pid: number): Promise<Foreground> => {
    const foreground = await (options.foreground ?? foregroundOf)(pid);
    return { ...foreground, harness: harnessOfProgram(foreground.program, (harness) => options.harnessPath?.(harness)) };
  };
  const { scrollbackDir } = options;
  if (scrollbackDir !== undefined) mkdirSync(scrollbackDir, { recursive: true, mode: 0o700 });
  const screenFile = (sessionId: string) => join(scrollbackDir!, `${sessionId}.json`);
  /**
   * Sessions the user (or the daemon, on their behalf) is ending, which a shutdown then doesn't count as its doing:
   * what had the daemon end each one.
   */
  const killing = new Map<string, string>();
  /** Set once `killAll` is called: the host starts no more sessions. */
  let closing = false;
  /** Live sessions by the SHA-256 of their board token. Only in memory: a session can't outlive the daemon. */
  const boardTokens = new Map<string, string>();
  /** Sessions the daemon is ending because it is going away: they are stopped by restart. */
  const stoppedByShutdown = new Set<string>();

  /** Writes the screen to disk, whole or not at all: `screen`, or the session's as it is now. */
  const writeScreen = (session: LiveSession, screen: SavedScreen = currentScreen(session)) => {
    if (scrollbackDir === undefined) return;
    const file = screenFile(session.info.id);
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(screen), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      options.log(`could not save the screen of ${session.info.id}: ${(error as Error).message}`);
    }
  };

  const currentScreen = ({ model, serializer }: LiveSession): SavedScreen => ({
    cols: model.cols,
    rows: model.rows,
    data: serializer.serialize({ scrollback: SCROLLBACK_LINES }),
  });

  const readScreen = (sessionId: string): SavedScreen | undefined => {
    if (scrollbackDir === undefined) return undefined;
    try {
      const screen = JSON.parse(readFileSync(screenFile(sessionId), 'utf8')) as SavedScreen;
      return typeof screen.data === 'string' ? screen : undefined;
    } catch {
      return undefined;
    }
  };

  /** Saves the session's screen once the model has parsed what came so far, and for a shell notes its folder. */
  const save = (session: LiveSession) => {
    const { id, pid, harness } = session.info;
    session.unsavedSince = undefined;
    session.model.write('', () => {
      if (sessions.has(id)) writeScreen(session);
    });
    if (harness === null) {
      void lookupCwd(id, pid).then((cwd) => {
        if (cwd === undefined || !sessions.has(id) || cwd === session.lastCwd) return;
        session.lastCwd = cwd;
        updateLastCwd.run(cwd, id);
        options.onCwd?.(id);
      });
      void findForeground(pid).then((foreground) => {
        const known = session.foreground ?? { busy: false, ports: [], harness: null };
        const same = foreground.busy === known.busy && foreground.ports.join() === known.ports.join() && (foreground.harness ?? null) === (known.harness ?? null);
        if (!sessions.has(id) || same) return;
        session.foreground = foreground;
        options.onShellState?.(id);
      });
    }
  };

  /**
   * Notes output, and saves the screen once it has gone quiet for `saveQuietMs`, or `saveMaxWaitMs` after the first
   * unsaved output if it never does. One timer per session, re-armed only when it fires, not on every chunk.
   */
  const scheduleSave = (session: LiveSession) => {
    if (scrollbackDir === undefined && session.info.harness !== null) return;
    const now = Date.now();
    session.lastOutputAt = now;
    session.unsavedSince ??= now;
    if (session.saveTimer !== undefined) return;
    const arm = (delay: number) => {
      session.saveTimer = setTimeout(() => {
        session.saveTimer = undefined;
        if (!sessions.has(session.info.id) || session.unsavedSince === undefined) return;
        const at = Date.now();
        const due = Math.min(session.lastOutputAt! + saveQuietMs, session.unsavedSince + saveMaxWaitMs);
        if (at >= due) save(session);
        else arm(due - at);
      }, delay);
      session.saveTimer.unref();
    };
    arm(saveQuietMs);
  };

  /** Shows an ended session: its saved screen, if any, then that it has exited. */
  const attachEnded = (sessionId: string, subscriber: SessionSubscriber) => {
    const row = selectRow.get(sessionId) as SessionRow | undefined;
    if (row === undefined || row.ended_at === null) throw new Error(`no session ${sessionId}`);
    const screen = readScreen(sessionId);
    const { cols, rows } = screen ?? DEFAULT_SIZE;
    sendScreen(subscriber, sessionId, screen ?? { ...DEFAULT_SIZE, data: '' });
    const session: SessionInfo = {
      id: row.id,
      harness: row.harness,
      cwd: row.cwd,
      pid: 0,
      cols,
      rows,
      createdAt: row.created_at,
      endedAt: row.ended_at,
      exitCode: row.exit_code,
      stoppedByRestart: row.stopped_by_restart === 1,
    };
    subscriber.send({ type: 'session.exited', sessionId, session });
  };

  function setSize(session: LiveSession, { cols, rows }: TerminalSize): void {
    backend.resize(session.info.id, cols, rows);
    session.model.resize(cols, rows);
    session.info = { ...session.info, cols, rows };
  }

  /** Sizes the terminal as its viewers' votes say, if that is a change: an unneeded resize still reflows a TUI. */
  function sizeToVotes(session: LiveSession): void {
    const size = session.sizeVotes.size();
    if (size !== undefined && (size.cols !== session.info.cols || size.rows !== session.info.rows)) setSize(session, size);
  }

  /** Only a client that had a say can change the size by leaving: one that never voted leaves the terminal be. */
  function leave(session: LiveSession, subscriber: SessionSubscriber): void {
    if (session.sizeVotes.left(subscriber)) sizeToVotes(session);
  }

  const live = (sessionId: string): LiveSession => {
    const session = sessions.get(sessionId);
    if (session === undefined) throw new Error(`no live session ${sessionId}`);
    return session;
  };

  /** (Re)starts an attachment: the snapshot goes out once the model has caught up with the output so far. */
  function startAttachment(session: LiveSession, subscriber: SessionSubscriber): void {
    const attachment: Attachment = { state: 'pending', queue: [], queuedLength: 0 };
    session.attachments.set(subscriber, attachment);
    // The callback runs once the model has parsed everything written so far, and nothing after it; output that
    // arrives meanwhile is queued, so the client sees the snapshot and then every byte after it exactly once.
    session.model.write('', () => {
      if (session.attachments.get(subscriber) !== attachment) return;
      sendSnapshot(session, subscriber);
      for (const event of attachment.queue) subscriber.send(event);
      session.attachments.set(subscriber, { state: 'ready', limit: subscriber.backlog() + SUBSCRIBER_HIGH_WATER_BYTES });
    });
  }

  function sendSnapshot(session: LiveSession, subscriber: SessionSubscriber): void {
    sendScreen(subscriber, session.info.id, currentScreen(session));
  }

  /** Shows `screen` to the subscriber afresh: a snapshot, then output with the rest of a long one. */
  function sendScreen(subscriber: SessionSubscriber, sessionId: string, { cols, rows, data }: SavedScreen): void {
    const [first = '', ...rest] = chunk(data, snapshotChunkLength);
    subscriber.send({ type: 'session.snapshot', sessionId, data: first, cols, rows });
    for (const data of rest) subscriber.send({ type: 'session.output', sessionId, data });
  }

  function fallBehind(session: LiveSession, subscriber: SessionSubscriber): void {
    const attachment: Attachment = { state: 'behind' };
    session.attachments.set(subscriber, attachment);
    subscriber.whenDrained(() => {
      if (session.attachments.get(subscriber) === attachment && sessions.has(session.info.id)) {
        startAttachment(session, subscriber);
      }
    });
  }

  function deliver(session: LiveSession, event: DaemonEvent & { data: string }): void {
    for (const [subscriber, attachment] of session.attachments) {
      if (attachment.state === 'ready') {
        if (subscriber.backlog() > attachment.limit) fallBehind(session, subscriber);
        else subscriber.send(event);
      } else if (attachment.state === 'pending') {
        attachment.queue.push(event);
        attachment.queuedLength += event.data.length;
        // The model is far behind the PTY: start over with a later snapshot rather than queue without bound.
        if (attachment.queuedLength > SUBSCRIBER_HIGH_WATER_BYTES) startAttachment(session, subscriber);
      }
    }
  }

  async function kill(sessionId: string): Promise<SessionInfo> {
    const ending = exiting.get(sessionId);
    if (ending !== undefined) return { ...(await ending.exited) };
    const session = live(sessionId);
    backend.kill(sessionId);
    const escalate = setTimeout(() => {
      if (sessions.has(sessionId)) backend.kill(sessionId, 'SIGKILL');
    }, killGraceMs);
    try {
      return { ...(await session.exited) };
    } finally {
      clearTimeout(escalate);
    }
  }

  function start(spec: SessionSpec): SessionInfo {
    const { id, harness, cwd, cols, rows } = spec;
    if (closing) throw new Error(`session ${id} not started: the daemon is shutting down`);
    if (!isAbsolute(cwd)) throw new Error(`the working directory must be an absolute path: ${cwd}`);
    if (!isDirectory(cwd)) throw new Error(`not a directory: ${cwd}`);
    if (sessions.has(id) || exiting.has(id)) throw new Error(`session ${id} is still live`);
    const boardToken = options.board === undefined ? undefined : newToken();
    const env = boardToken === undefined ? spec.env : withBoardEnv(spec.env, options.board!, boardToken, spec.zoneId ?? null);
    const terminal = backend.spawn({ id, command: spec.command, args: spec.args, cwd, env, cols, rows });
    const createdAt = new Date().toISOString();
    try {
      upsert.run(id, harness, spec.hookTokenSha256, cwd, createdAt);
    } catch (error) {
      backend.kill(id, 'SIGKILL');
      throw error;
    }
    const boardTokenSha256 = boardToken === undefined ? undefined : hashToken(boardToken);
    if (boardTokenSha256 !== undefined) boardTokens.set(boardTokenSha256, id);

    const model = new xtermHeadless.Terminal({ cols, rows, scrollback: SCROLLBACK_LINES, allowProposedApi: true });
    const serializer = serializerOf(model);
    // The same widths as the renderer's terminal, so a snapshot's rows hold the cells the harness drew.
    model.loadAddon(new xtermGraphemes.UnicodeGraphemesAddon());
    eraseAboveSafely(model);
    if (spec.restore !== undefined) model.write(spec.restore);
    const info: SessionInfo = {
      id,
      harness,
      cwd,
      pid: terminal.pid,
      cols,
      rows,
      createdAt,
      endedAt: null,
      exitCode: null,
      stoppedByRestart: false,
    };
    let resolveExited!: (info: SessionInfo) => void;
    const session: LiveSession = {
      info,
      model,
      serializer,
      attachments: new Map(),
      sizeVotes: createSizeVotes(),
      exited: new Promise((resolve) => (resolveExited = resolve)),
    };
    // Claude Code's TUI takes what it drew with it as it exits: its last screen is the one it left. (Codex is not
    // watched: what it leaves is not yet known.)
    if (harness === 'claude') session.leftScreen = watchLeftScreen(model, serializer, SCROLLBACK_LINES);
    sessions.set(id, session);
    try {
      options.onStart?.(id);
    } catch (error) {
      // Telling others it started must not leave a live terminal with no owner.
      options.log(`onStart for ${id} failed: ${(error as Error).message}`);
    }

    // Flow control for the model: xterm drops (throws on) writes once too much is waiting to be parsed.
    let unparsed = 0;
    let paused = false;
    backend.attach(id, {
      onData(data) {
        // Output a terminal sends after it exited (its model is gone, and the database may be too) goes nowhere.
        if (sessions.get(id) !== session) return;
        options.onOutput?.(id);
        unparsed += data.length;
        model.write(data, () => {
          unparsed -= data.length;
          if (paused && unparsed < MODEL_LOW_WATER && sessions.has(id)) {
            paused = false;
            backend.resume(id);
          }
        });
        if (!paused && unparsed > MODEL_HIGH_WATER) {
          paused = true;
          backend.pause(id);
        }
        deliver(session, { type: 'session.output', sessionId: id, data });
        scheduleSave(session);
        if (harness === null) {
          const status = lastExitStatus(data);
          if (status !== undefined && status !== session.lastStatus) {
            session.lastStatus = status;
            options.onShellState?.(id);
          }
        }
      },
      onExit(exit) {
        sessions.delete(id);
        lookupCwd.forget(id);
        exiting.set(id, session);
        clearTimeout(session.saveTimer);
        const ended: SessionInfo = {
          ...session.info,
          endedAt: new Date().toISOString(),
          exitCode: exitCode(exit),
          stoppedByRestart: stoppedByShutdown.has(id),
        };
        // Anything that ends a harness logs why: one ended by a signal the daemon never sent was ended from outside.
        const endedBy = killing.get(id) ?? (stoppedByShutdown.has(id) ? 'its shutdown' : undefined);
        options.log(
          `${harness ?? 'shell'} session ${id} (pid ${terminal.pid}) exited ${exitHow(exit)}, ` +
            (endedBy === undefined ? 'not ended by the daemon' : `ended by the daemon for ${endedBy}`),
        );
        killing.delete(id);
        stoppedByShutdown.delete(id);
        if (boardTokenSha256 !== undefined) boardTokens.delete(boardTokenSha256);
        session.info = ended;
        markEnded.run(ended.endedAt, ended.exitCode, ended.stoppedByRestart ? 1 : 0, id);
        options.onExit?.(ended);
        // Let pending snapshots and their queued output go out first.
        model.write('', () => {
          const left = session.leftScreen?.last();
          writeScreen(session, left);
          // What is attached took the harness leaving its screen as it went: it is shown the screen it left instead.
          if (left !== undefined) for (const subscriber of session.attachments.keys()) sendScreen(subscriber, id, left);
          exiting.delete(id);
          model.dispose();
          session.attachments.clear();
          options.broadcast({ type: 'session.exited', sessionId: id, session: ended });
          resolveExited(ended);
        });
      },
    });
    options.log(`started ${harness ?? 'shell'} session ${id} (pid ${terminal.pid}) in ${cwd}`);
    return { ...info };
  }

  return {
    screenLine(sessionId) {
      const session = sessions.get(sessionId) ?? exiting.get(sessionId);
      if (session === undefined) return Promise.resolve(null);
      return new Promise((resolve) => session.model.write('', () => resolve(lastScreenLine(session.model))));
    },

    ending: (sessionId) => exiting.get(sessionId)?.exited,

    screenLines(sessionId) {
      const session = sessions.get(sessionId);
      if (session === undefined) return Promise.resolve(null);
      return new Promise((resolve) => session.model.write('', () => resolve(visibleLines(session.model))));
    },

    createShell({ cols, rows, cwd = options.homeDir ?? homedir(), id = randomUUID(), restore, zoneId }) {
      // Shell sessions get no harness hooks, but every row carries a token; this one is never handed out.
      const hookTokenSha256 = hashToken(newToken());
      const { shell: command, shellArgs: args, shellIntegrationDir } = options;
      const base = sessionEnv(id);
      const env = shellIntegrationDir === undefined ? base : { ...base, ...shellIntegrationEnv(command, shellIntegrationDir, base) };
      return start({ id, harness: null, command, args, cwd, env, cols, rows, hookTokenSha256, restore, zoneId });
    },

    sessionForBoardToken: (token) => boardTokens.get(hashToken(token)),

    start,

    list: () => [...sessions.values()].map((session) => ({ ...session.info })),

    attach(sessionId, subscriber) {
      const session = sessions.get(sessionId);
      if (session === undefined) attachEnded(sessionId, subscriber);
      else startAttachment(session, subscriber);
    },

    detach(sessionId, subscriber) {
      const session = sessions.get(sessionId);
      if (session === undefined) return;
      session.attachments.delete(subscriber);
      leave(session, subscriber);
    },

    detachAll(subscriber) {
      for (const session of sessions.values()) {
        session.attachments.delete(subscriber);
        leave(session, subscriber);
      }
    },

    write(sessionId, data, by) {
      const session = live(sessionId);
      // The terminal takes its typist's size before their keys reach it, so what they typed is read at that size.
      if (by !== undefined) {
        session.sizeVotes.typed(by);
        sizeToVotes(session);
      }
      backend.write(sessionId, data);
    },

    resize(sessionId, size, by) {
      const session = live(sessionId);
      const resizes = by.resizes ?? 'always';
      if (resizes === 'never') throw new RpcMethodError(RPC_ERROR.invalidRequest, "this client can only watch the terminal, not size it");
      session.sizeVotes.resized(by, size, { counts: resizes === 'always' });
      sizeToVotes(session);
    },

    kill(sessionId, why) {
      if (sessions.has(sessionId) && !killing.has(sessionId)) killing.set(sessionId, why);
      return kill(sessionId);
    },

    async killAll({ stoppedByRestart }) {
      closing = true;
      // A session the user is already stopping ends by their hand, not the shutdown's.
      for (const id of sessions.keys()) {
        if (killing.has(id)) continue;
        if (stoppedByRestart) stoppedByShutdown.add(id);
        else killing.set(id, 'its stop');
      }
      await Promise.all([...sessions.keys()].map(kill));
      // Those that ended on their own just before still save their screen and say so first.
      await Promise.all([...exiting.values()].map((session) => session.exited));
    },

    savedScreen: readScreen,

    shellState(sessionId) {
      const session = sessions.get(sessionId);
      return {
        busy: session?.foreground?.busy ?? false,
        ports: session?.foreground?.ports ?? [],
        harness: session?.foreground?.harness ?? null,
        lastStatus: session?.lastStatus,
      };
    },

    async foregroundNow(sessionId) {
      const session = sessions.get(sessionId);
      return session === undefined ? null : findForeground(session.info.pid);
    },

    async shellHarnessNow(sessionId) {
      const session = sessions.get(sessionId);
      if (session === undefined) return null;
      const foreground = await findForeground(session.info.pid);
      const changed = (foreground.harness ?? null) !== (session.foreground?.harness ?? null);
      session.foreground = foreground;
      // The tile follows what was just read, not the last quiet save.
      if (changed) options.onShellState?.(sessionId);
      return foreground.harness ?? null;
    },

    forget(sessionId) {
      if (scrollbackDir !== undefined) rmSync(screenFile(sessionId), { force: true });
    },

    async folderOf(sessionId) {
      const session = sessions.get(sessionId);
      if (session !== undefined) return (await lookupCwd(sessionId, session.info.pid)) ?? session.lastCwd ?? session.info.cwd;
      const row = db.prepare('SELECT cwd, last_cwd FROM sessions WHERE id = ?').get(sessionId) as { cwd: string; last_cwd: string | null } | undefined;
      if (row === undefined) throw new Error(`no session ${sessionId}`);
      return row.last_cwd ?? row.cwd;
    },
  };
}

/** Splits `text` into pieces of at most `length` code units, never between the halves of a surrogate pair. */
export function chunk(text: string, length: number): string[] {
  const pieces: string[] = [];
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + length, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && end - start > 1 && last >= 0xd800 && last <= 0xdbff) end--;
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces;
}

/**
 * The environment of anything the daemon starts, a session or an edge's gate: `base` minus what only made sense for
 * the daemon itself, and with text in UTF-8 when `base` names no language. The daemon's own commands (`git`, `ps`,
 * `lsof`) don't come through here, so what it reads of them stays the same.
 */
export function childEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) if (value !== undefined) env[key] = value;
  // The daemon runs on Electron as Node (ADR-0001); an Electron app started from the shell, or a gate's e2e, must not.
  delete env.ELECTRON_RUN_AS_NODE;
  return withUtf8Language(env, utf8Locale());
}

/**
 * What a board hands a session (ADR-0010). A daemon started inside a session of another board, as a test run or a dev
 * app started by a board agent is, has that board's in its own env: a session of this board must not inherit them,
 * or it posts hooks to, and acts as, the other board.
 */
const BOARD_SESSION_VARS = [HOOK_URL_ENV, HOOK_TOKEN_ENV, BOARD_SOCKET_ENV, BOARD_TOKEN_ENV, BOARD_ZONE_ENV, BOARD_SESSION_ENV];

/**
 * A session's environment: `base` (the daemon's own by default), minus what only made sense for the daemon itself
 * and any other board's session variables, plus `extra`.
 */
export function sessionEnv(
  sessionId: string,
  base: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
): Record<string, string> {
  const env = childEnv(base);
  for (const name of BOARD_SESSION_VARS) delete env[name];
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env[BOARD_SESSION_ENV] = sessionId;
  return Object.assign(env, extra);
}

/**
 * `env` with the board env added (ADR-0010): the socket, the session's board token, its zone if it has one, and the
 * CLI's folder first on PATH.
 */
function withBoardEnv(
  env: Record<string, string>,
  board: { socketPath: string; cliDir: string },
  token: string,
  zoneId: string | null,
): Record<string, string> {
  const next: Record<string, string> = { ...env, [BOARD_SOCKET_ENV]: board.socketPath, [BOARD_TOKEN_ENV]: token };
  if (zoneId === null) delete next[BOARD_ZONE_ENV];
  else next[BOARD_ZONE_ENV] = zoneId;
  next.PATH = env.PATH ? `${board.cliDir}${delimiter}${env.PATH}` : board.cliDir;
  return next;
}

function exitCode(exit: TerminalExit): number | null {
  return exit.signal ? null : exit.exitCode;
}

/** How the process ended, for the log: on a signal, by name where it has one, or with its exit code. */
function exitHow(exit: TerminalExit): string {
  if (!exit.signal) return `with code ${exit.exitCode}`;
  const name = Object.entries(constants.signals).find(([, number]) => number === exit.signal)?.[0];
  return `on ${name ?? `signal ${exit.signal}`}`;
}

/** Box drawing, which frames a TUI's prompt and panels: no part of what a line says. */
export const BOX_DRAWING = /[\u2500-\u257f]/g;

/** Line `y` of `model`'s buffer as text, box drawing taken out and its runs of spaces joined. */
const lineText = (model: xtermHeadless.Terminal, y: number) =>
  oneLine(model.buffer.active.getLine(y)?.translateToString(true).replace(BOX_DRAWING, ' ') ?? '');

/** The last line of `model`'s screen with text on it once box drawing is taken out, or null for none. */
function lastScreenLine(model: xtermHeadless.Terminal): string | null {
  for (let y = model.buffer.active.baseY + model.rows - 1; y >= 0; y--) {
    const text = lineText(model, y);
    if (text) return text;
  }
  return null;
}

/** The lines of `model`'s screen, top to bottom, box drawing taken out. */
export function visibleLines(model: xtermHeadless.Terminal): string[] {
  const top = model.buffer.active.baseY;
  return Array.from({ length: model.rows }, (_, row) => lineText(model, top + row));
}
