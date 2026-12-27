import type { AgentShell, AgentWorkflow, ChatEntry, ShellEnd, WorkflowEnd } from '@agent-board/daemon/protocol';
import { plural } from '@agent-board/daemon/text-words';
import { sameItems } from '../same-items';
import { duration, msBetween } from './chat';

/** What every task an agent left running in the background has, as the chat's badge, the bar and the card tell of it. */
interface BackgroundTask {
  /** The tool call that started it; its words and start when no call is known. */
  id: string;
  /** What its output, or what it is at, is asked for by; null when no call is known. */
  toolUseId: string | null;
  /** When a running one started. */
  since?: string;
  /** How long an ended one took. */
  ms?: number;
  /** Whether the chat holds the call that started it, so has somewhere to show it. */
  inChat: boolean;
  /** Whether it runs, or ended since the last message. */
  recent: boolean;
  /** Whether the same one was started again after it ended. */
  rerun: boolean;
}

/** A command left running. */
export interface CommandShell extends BackgroundTask {
  kind: 'shell';
  command: string;
  state: 'running' | ShellEnd['outcome'];
  exitCode?: number;
}

/** A workflow launched, with the counts its end gives. */
export interface Workflow extends BackgroundTask, Pick<WorkflowEnd, 'agents' | 'failed' | 'tokens'> {
  kind: 'workflow';
  name: string;
  state: 'running' | WorkflowEnd['outcome'];
}

/** A background shell or a workflow: both share the chat's badges, the bar and the card. */
export type Shell = CommandShell | Workflow;

/** What a shell is told by: its command, or the workflow's name. */
export const shellTitle = (shell: Shell): string => (shell.kind === 'workflow' ? shell.name : shell.command);

/** A shell or a workflow, as the board lists it. */
export type ListedShell = AgentShell | AgentWorkflow;

/** One the board has listed while the chat was open; `running` until it has been gone from the list for a while. */
export type SeenShell = ListedShell & {
  running: boolean;
  /** When the board stopped listing it, by the clock `seeShells` is given. */
  goneAt?: number;
};

/** How long a shell the board no longer lists still counts as running: its end reaches the transcript a little later. */
export const SHELL_HOLD_MS = 10_000;

const kindOf = (shell: ListedShell): Shell['kind'] => ('name' in shell ? 'workflow' : 'shell');
const titleOf = (shell: ListedShell) => ('name' in shell ? shell.name : shell.command);
const seenKey = (shell: ListedShell) => shell.toolUseId ?? `${titleOf(shell)}\n${shell.startedAt}`;

/**
 * The shells seen so far with what the board lists now: `seen` itself when nothing changed. One with a call is kept after
 * it is gone, as the chat may have dropped the call by the time its end is told.
 */
export function seeShells(seen: SeenShell[], listed: ListedShell[], now: number): SeenShell[] {
  const listedKeys = new Set(listed.map(seenKey));
  const before = new Map(seen.map((shell) => [seenKey(shell), shell]));
  const next = seen.flatMap((shell): SeenShell[] => {
    if (listedKeys.has(seenKey(shell)) || !shell.running) return [shell];
    if (shell.goneAt === undefined) return [{ ...shell, goneAt: now }];
    if (now - shell.goneAt < SHELL_HOLD_MS) return [shell];
    return shell.toolUseId === null ? [] : [{ ...shell, running: false }];
  });
  for (const one of listed) {
    const shell: SeenShell = { ...one, running: true };
    const known = before.get(seenKey(shell));
    if (known === undefined) next.push(shell);
    else if (!known.running || known.goneAt !== undefined) next[next.indexOf(known)] = shell;
  }
  return sameItems(next, seen) ? seen : next;
}

/**
 * Tells `onSeen` of the shells seen as the board lists `listed`, now and as each one it no longer lists is held long enough,
 * until the function it gives back is called.
 */
export function followShells(before: SeenShell[], listed: ListedShell[], onSeen: (seen: SeenShell[]) => void): () => void {
  let seen = before;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    // Not the wall clock: set back during the hold, it would keep a shell running for as long again.
    const now = performance.now();
    const next = seeShells(seen, listed, now);
    if (next !== seen) onSeen((seen = next));
    const held = seen.flatMap((shell) => (shell.running && shell.goneAt !== undefined ? [shell.goneAt + SHELL_HOLD_MS] : []));
    // Set again by every look that leaves one held, as a timer can fire a little early.
    if (held.length > 0) timer = setTimeout(look, Math.max(1, Math.min(...held) - now));
  };
  look();
  return () => clearTimeout(timer);
}

/** A call in the chat that left a shell running or launched a workflow, or that the board says did. */
interface StartingCall {
  id: string;
  kind: Shell['kind'];
  /** Its command, or the workflow's name: undefined until its result says that. */
  title?: string;
  index: number;
  startedAt?: string;
  background: boolean;
}

const time = (at: string | undefined) => (at === undefined ? 0 : Date.parse(at) || 0);

/**
 * The workflows and shells of a conversation whose state is known, workflows first and each oldest first, and where its last message is. An end in the
 * transcript says how one went; else it runs if the board says so; else nothing is known, and it is left out. `first` is
 * where `entries` starts in the whole conversation.
 */
export function chatShells(entries: ChatEntry[], seen: SeenShell[], first = 0): { list: Shell[]; lastMessage: number } {
  const calls = new Map<string, StartingCall>();
  const ends = new Map<string, { end: ShellEnd | WorkflowEnd; index: number; at?: string }>();
  let lastMessage = -1;
  entries.forEach((entry, index) => {
    if (entry.kind === 'user') lastMessage = index;
    else if (entry.kind === 'tool-call') {
      const command = (entry.input as { command?: unknown } | null)?.command;
      const call = { id: entry.id, index, startedAt: entry.at, background: false };
      if (entry.name === 'Workflow') calls.set(entry.id, { ...call, kind: 'workflow' });
      else if (typeof command === 'string') calls.set(entry.id, { ...call, kind: 'shell', title: command });
    } else if (entry.kind === 'tool-result' && (entry.background ?? entry.workflow)) {
      const call = calls.get(entry.id);
      if (call) Object.assign(call, { background: true, startedAt: entry.at ?? call.startedAt }, entry.workflow && { title: entry.workflow.name });
    } else if (entry.kind === 'notified') {
      const end = entry.shell ?? entry.workflow;
      if (end) ends.set(end.toolUseId, { end, index, at: entry.at });
    }
  });

  const seenBy = new Map<string, SeenShell>();
  const unplaced: SeenShell[] = [];
  for (const shell of seen) if (shell.toolUseId !== null) seenBy.set(shell.toolUseId, shell);
  for (const shell of seen) {
    if (shell.toolUseId !== null) continue;
    const call = callOf(shell, [...calls.values()], (id) => seenBy.has(id), (id) => ends.get(id)?.at);
    if (call) seenBy.set(call.id, shell);
    else unplaced.push(shell);
  }

  const ids = new Set([...[...calls.values()].filter((call) => call.background).map((call) => call.id), ...seenBy.keys()]);
  const known = [...ids].flatMap((id) => {
    const call = calls.get(id);
    const shell = seenBy.get(id);
    const ended = ends.get(id);
    const title = call?.title ?? (shell && titleOf(shell));
    const kind = call?.kind ?? (shell && kindOf(shell));
    if (title === undefined || kind === undefined || (!ended && !shell?.running)) return [];
    const startedAt = shell?.startedAt ?? call?.startedAt;
    const ms = (ended && 'ms' in ended.end ? ended.end.ms : undefined) ?? msBetween(call?.background ? call.startedAt : startedAt, ended?.at);
    const task = { id, toolUseId: id, inChat: call !== undefined };
    return [
      {
        startedAt,
        startIndex: call?.index ?? -1,
        endIndex: ended?.index,
        shell: ended
          ? { ...task, ...endedAs(kind, title, ended.end), ...(ms === undefined ? {} : { ms }) }
          : { ...task, ...titled(kind, title), state: 'running' as const, ...(startedAt === undefined ? {} : { since: startedAt }) },
      },
    ];
  });
  const nameless = unplaced
    .filter((shell) => shell.running)
    .map((shell) => ({
      startedAt: shell.startedAt,
      startIndex: -1,
      endIndex: undefined,
      shell: { id: seenKey(shell), toolUseId: null, inChat: false, ...titled(kindOf(shell), titleOf(shell)), state: 'running' as const, since: shell.startedAt },
    }));
  const starts = [...calls.values()].filter((call) => call.background || seenBy.has(call.id));

  const list = [...known, ...nameless]
    .sort((a, b) => Number(b.shell.kind === 'workflow') - Number(a.shell.kind === 'workflow') || time(a.startedAt) - time(b.startedAt) || a.startIndex - b.startIndex)
    .map(({ shell, endIndex }): Shell => ({
      ...shell,
      recent: endIndex === undefined || endIndex > lastMessage,
      rerun: endIndex !== undefined && starts.some((call) => call.index > endIndex && call.kind === shell.kind && call.title === ('name' in shell ? shell.name : shell.command)),
    }));
  return { list, lastMessage: lastMessage === -1 ? -1 : first + lastMessage };
}

const titled = (kind: Shell['kind'], title: string) => (kind === 'workflow' ? { kind, name: title } : { kind, command: title });

/** A shell or a workflow with how its end says it went. */
function endedAs(kind: Shell['kind'], title: string, end: ShellEnd | WorkflowEnd) {
  if (kind === 'workflow') {
    const { agents, failed, tokens } = end as WorkflowEnd;
    const counts = Object.entries({ agents, failed, tokens }).filter(([, count]) => count !== undefined);
    return { kind, name: title, state: end.outcome, ...(Object.fromEntries(counts) as Pick<WorkflowEnd, 'agents' | 'failed' | 'tokens'>) };
  }
  const { outcome, exitCode } = end as ShellEnd;
  return { kind, command: title, state: outcome, ...(exitCode === undefined ? {} : { exitCode }) };
}

/**
 * The call a shell the board named none for came from: of the calls with its command or name that no other shell has, the one that
 * started nearest to it, the newer of two. One that ended before the shell was seen isn't it.
 */
function callOf(shell: SeenShell, calls: StartingCall[], taken: (id: string) => boolean, endedAt: (id: string) => string | undefined): StartingCall | undefined {
  const apart = (call: StartingCall) => (call.startedAt === undefined ? Infinity : Math.abs(time(call.startedAt) - time(shell.startedAt)));
  return calls
    .filter((call) => call.background && call.kind === kindOf(shell) && call.title === titleOf(shell) && !taken(call.id))
    .filter((call) => endedAt(call.id) === undefined || time(endedAt(call.id)) >= time(shell.startedAt))
    .reduce<StartingCall | undefined>((best, call) => (best === undefined || apart(call) <= apart(best) ? call : best), undefined);
}

/** How a shell stands, in a few words. A running one never says for how long: the bar and the card do. */
export function shellWords(shell: Shell): string {
  if (shell.state === 'finished') return shell.ms === undefined ? 'finished' : `finished in ${duration(shell.ms)}`;
  if (shell.state === 'failed' && shell.kind === 'shell' && shell.exitCode !== undefined) return `failed, exit ${shell.exitCode}`;
  return shell.state;
}

/** The bar above the message box, closed. */
export interface ShellBarWords {
  /** How many run, if any do. */
  running?: string;
  /** What failed, if anything has: told apart, as only it is in red. */
  failed?: string;
  /** The commands and the workflows' names. */
  commands: string;
  /** Since when the only one runs. */
  since?: string;
  /** The call of the only one running, when it is a workflow: what it is at goes after its name. */
  workflow?: string;
}

/** Shells and workflows counted: `2 workflows, 1 shell`. */
function tally(shells: Shell[]): string {
  const workflows = shells.filter((shell) => shell.kind === 'workflow').length;
  const commands = shells.length - workflows;
  return [workflows > 0 && plural(workflows, 'workflow'), commands > 0 && plural(commands, 'shell')].filter(Boolean).join(', ');
}

/** What the bar says: nothing unless a shell or a workflow runs, or failed since the last message and wasn't started again. */
export function shellBar(shells: Shell[]): ShellBarWords | undefined {
  const running = shells.filter((shell) => shell.state === 'running');
  const failed = shells.filter((shell) => shell.state === 'failed' && shell.recent && !shell.rerun);
  if (running.length === 0 && failed.length === 0) return undefined;
  const only = failed.length === 0 && running.length === 1 ? running[0] : undefined;
  return {
    ...(running.length === 0 ? {} : { running: `${tally(running)} running` }),
    ...(failed.length === 0 ? {} : { failed: running.length > 0 ? `${failed.length} failed` : failedAlone(failed) }),
    // The failed first: they are what the bar has its cross for, and what it opens the card at.
    commands: [...failed, ...running].map(shellTitle).join(' · '),
    ...(only?.since === undefined ? {} : { since: only.since }),
    ...(only?.kind === 'workflow' && only.toolUseId !== null ? { workflow: only.toolUseId } : {}),
  };
}

/** What the bar says of those that failed with none running: how the only one ended, or how many there are. */
function failedAlone(failed: Shell[]): string {
  const [only] = failed;
  if (only === undefined || failed.length > 1) return `${tally(failed)} failed`;
  if (only.kind === 'workflow') return 'Workflow failed';
  return only.exitCode === undefined ? 'Shell failed' : `Shell failed, exit ${only.exitCode}`;
}

/** The shells the card lists: those that run or ended since the last message, and those whose badges were pressed. */
export function cardShells(shells: Shell[], pressed: string[] = []): Shell[] {
  return shells.filter((shell) => shell.recent || pressed.includes(shell.id));
}
