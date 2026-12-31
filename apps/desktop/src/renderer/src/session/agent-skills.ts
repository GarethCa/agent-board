// Each agent's skills and commands, as its message box lists them and a message is marked by, and those an agent about to
// be started would have. They are read as they are asked for, and shown as last read while they are read again.
import { useEffect, useSyncExternalStore } from 'react';
import type { AgentSkill, Harness, SkillsPlace } from '@agent-board/daemon/protocol';
import { mayLead, skillEntries, skillLength, type Uses } from './skill-list';

/** Where a new agent would start, and its zone's account, which the daemon looks up itself: another one's skills are read anew. */
export type NewAgentPlace = SkillsPlace & { account?: string | undefined };

/** Whose skills: a running agent's, by its session id, or a new one's, by where it would start. */
export type SkillsOf = string | NewAgentPlace;

export type SkillsRead = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; skills: readonly AgentSkill[] };

const LOADING: SkillsRead = { status: 'loading' };
const reads = new Map<string, SkillsRead>();
const asking = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
/** How many times each skill was sent from the board, as last read. */
let uses: Uses = new Map();

const keyOf = (of: SkillsOf) => (typeof of === 'string' ? of : JSON.stringify([of.harness, of.zoneId, of.account ?? null, of.repo ?? null]));

const tell = () => listeners.forEach((listener) => listener());

function put(key: string, read: SkillsRead): void {
  reads.set(key, read);
  tell();
}

/** Reads the counts again. The list does without them when they can't be read. */
async function readUses(): Promise<void> {
  const read = await window.agentBoard.agents.skillUses().catch(() => undefined);
  if (read === undefined || (read.length === uses.size && read.every(({ name, count }) => uses.get(name) === count))) return;
  uses = new Map(read.map(({ name, count }) => [name, count]));
  tell();
}

export const skillUses = (): Uses => uses;

/** Counts one more use of the skill `name`: a message that starts with it has gone. One that can't be counted is let go. */
export function countUse(name: string | undefined): void {
  if (name !== undefined) void window.agentBoard.agents.skillUsed(name).then(readUses, () => {});
}

/** Counts the skill `name` a message starts with, if any, once it has gone. Says whether it went. */
export async function countingUse(name: string | undefined, sending: Promise<boolean>): Promise<boolean> {
  const went = await sending;
  if (went) countUse(name);
  return went;
}

/** What was last read for the agent: loading until its first answer. */
export const skillsRead = (of: SkillsOf): SkillsRead => reads.get(keyOf(of)) ?? LOADING;

async function read(of: SkillsOf): Promise<void> {
  const { agents } = window.agentBoard;
  const key = keyOf(of);
  const before = skillsRead(of);
  if (before.status === 'failed') put(key, LOADING);
  let next: SkillsRead;
  try {
    // Together, so that the list never shows and then puts others first.
    const [skills] = await Promise.all([typeof of === 'string' ? agents.skills(of) : agents.skillsAt(of), readUses()]);
    next = { status: 'ready', skills };
  } catch {
    // A list once read is still the best there is.
    if (before.status === 'ready') return;
    next = { status: 'failed' };
  }
  if (JSON.stringify(next) !== JSON.stringify(before)) put(key, next);
}

/** Reads the agent's skills again, once however many ask at a time. */
export function readSkills(of: SkillsOf): Promise<void> {
  const key = keyOf(of);
  const under = asking.get(key) ?? read(of).finally(() => asking.delete(key));
  asking.set(key, under);
  return under;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function useRead(of: SkillsOf): SkillsRead {
  const get = () => skillsRead(of);
  return useSyncExternalStore(subscribe, get, get);
}

/** How many times each skill was sent from the board, live in this window. */
export const useSkillUses = (): Uses => useSyncExternalStore(subscribe, skillUses, skillUses);

/** The agent's skills as last read, read again each time they become `wanted`. */
export function useSkills(of: SkillsOf, wanted: boolean): SkillsRead {
  const key = keyOf(of);
  useEffect(() => {
    if (wanted) void readSkills(of);
  }, [key, wanted]); // `key` is all that `of` says.
  return useRead(of);
}

/** How many characters of a message the agent was sent are its skill's name, known once its skills are read: once for all its messages. */
export function useSkillLength(sessionId: string, harness: Harness, words: string, wanted = true): number {
  const may = wanted && mayLead(words, harness);
  useEffect(() => {
    if (may && !reads.has(sessionId)) void readSkills(sessionId);
  }, [sessionId, may]);
  const read = useRead(sessionId);
  return may && read.status === 'ready' ? skillLength(words, skillEntries(read.skills, harness)) : 0;
}
