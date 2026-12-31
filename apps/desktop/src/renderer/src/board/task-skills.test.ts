import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AgentSkill, Harness } from '@agent-board/daemon/protocol';
import type { SkillsRead } from '../session/agent-skills';
import type { SkillEntry } from '../session/skill-list';
import { taskLeads, taskNow, useTaskSkills, type Before, type TaskSkills } from './task-skills';

/** What was read for each harness; still being read without one. */
const reads: Partial<Record<Harness, SkillsRead>> = {};
vi.mock('../session/agent-skills', () => ({ readSkills: () => Promise.resolve(), useSkillUses: () => new Map(), useSkills: ({ harness }: { harness: Harness }) => reads[harness] ?? { status: 'loading' } }));

const entry = (sign: '/' | '$', name: string): SkillEntry => ({ sign, name, description: null, expects: null, source: 'project', hidesProject: false });
const task = { text: '/deploy now', known: 'deploy', harness: 'codex', first: undefined, read: [entry('$', 'deploy')] } as const;

describe("a skill named in a new agent's task", () => {
  test('gets the sign of the harness it is changed to, before its list is read and if it never is', () => {
    expect(taskNow(task)).toEqual({ name: 'deploy', text: '$deploy now' });
    expect(taskNow({ ...task, text: '$deploy now' })).toEqual({ name: 'deploy' });
    expect(taskNow({ ...task, read: 'loading' })).toEqual({ name: 'deploy', text: '$deploy now' });
    expect(taskNow({ ...task, read: 'failed' })).toEqual({ name: 'deploy', text: '$deploy now', note: 'Codex’s skills couldn’t be read. If it has no deploy here, it would go as plain text.' });
  });

  test('says when there is none of its name there', () => {
    expect(taskNow({ ...task, read: [] }).note).toBe('Codex has no deploy here. It would go as plain text.');
    expect(taskNow({ ...task, harness: 'claude', text: '$deploy', read: [] }).note).toBe('Claude Code has no deploy here. It would go as plain text.');
  });

  test('is known when typed by hand with details, once listed', () => {
    expect(taskNow({ ...task, known: undefined })).toEqual({ name: 'deploy', text: '$deploy now' });
    expect(taskNow({ ...task, known: undefined, read: 'loading' })).toEqual({});
  });

  test('other words that start with a / are left alone', () => {
    expect(taskNow({ ...task, text: '/tmp is full', known: undefined })).toEqual({});
    expect(taskNow({ ...task, text: '/tmp is full', known: undefined, read: 'failed' })).toEqual({});
  });

  test('runs only at the very start of a message for Claude Code, anywhere for Codex', () => {
    expect([taskLeads('claude', undefined), taskLeads('claude', 'role'), taskLeads('codex', 'issue')]).toEqual([true, false, true]);
    const claude = { ...task, harness: 'claude', read: [entry('/', 'deploy')] } as const;
    expect(taskNow({ ...claude, first: 'role' }).note).toBe('The role’s instructions go before the task, so deploy would go as plain text.');
    expect(taskNow({ ...claude, first: 'issue' }).note).toBe('The issue goes before the task, so deploy would go as plain text.');
  });
});

interface Card {
  harness?: Harness;
  first?: Before;
  /** Typed or picked in the task. */
  text?: string;
  /** Where the caret is left in it. */
  caret?: [start: number, end: number];
}

/** The task's words and its note as the card stands after each change, once drawn. */
function after(...changes: Card[]): [text: string, note: string | undefined][] {
  return drawn(changes, null);
}

/** A text box as the browser keeps one: words set in it send its caret to their end. */
function textBox() {
  let words = '';
  const box = {
    selectionStart: 0,
    selectionEnd: 0,
    get value() {
      return words;
    },
    set value(next: string) {
      words = next;
      box.setSelectionRange(next.length, next.length);
    },
    setSelectionRange(start: number, end: number) {
      box.selectionStart = start;
      box.selectionEnd = end;
    },
  };
  return box;
}

function drawn(changes: Card[], box: ReturnType<typeof textBox> | null): [text: string, note: string | undefined][] {
  const seen: [string, string | undefined][] = [];
  const field = { current: box as HTMLTextAreaElement | null };
  function Task() {
    const [at, setAt] = useState(0);
    const [card, setCard] = useState<Card>({});
    const [text, setText] = useState('');
    const [shown, setShown] = useState(-1);
    const skills: TaskSkills = useTaskSkills({ place: { harness: card.harness ?? 'claude', zoneId: null }, first: card.first, text, setText, field });
    seen[at] = [text, skills.note];
    const change = changes[at];
    // Drawn once more before the next change, with what the card made of the last.
    if (shown !== at) setShown(at);
    else if (change !== undefined) {
      setAt(at + 1);
      setCard({ ...card, ...change });
      if (change.text !== undefined) {
        setText(change.text);
        if (box !== null) box.value = change.text;
      }
      if (change.caret !== undefined) box?.setSelectionRange(...change.caret);
    }
    return null;
  }
  renderToStaticMarkup(createElement(Task));
  return seen.slice(1);
}

describe('the New agent card', () => {
  const ready = (...names: string[]): SkillsRead => ({ status: 'ready', skills: names.map((name): AgentSkill => ({ name, description: null, expects: null, from: 'project' })) });

  beforeEach(() => {
    reads.claude = ready('deploy');
    delete reads.codex;
  });

  test('changes the sign of a picked name with the harness, there and back', () => {
    reads.codex = ready('deploy');
    expect(after({ text: '/deploy it' }, { harness: 'codex' }, { harness: 'claude' })).toEqual([
      ['/deploy it', undefined],
      ['$deploy it', undefined],
      ['/deploy it', undefined],
    ]);
  });

  test('leaves the caret where it is as the sign changes, typed by hand before other words or with the harness', () => {
    reads.codex = ready('deploy');
    const box = textBox();
    expect(drawn([{ harness: 'codex', text: '/deploy fix the login', caret: [8, 8] }], box)).toEqual([['$deploy fix the login', undefined]]);
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['$deploy fix the login', 8, 8]);

    drawn([{ text: '/deploy fix the login', caret: [8, 11] }, { harness: 'codex' }], box);
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['$deploy fix the login', 8, 11]);
  });

  test("changes it while Codex's list is still being read", () => {
    expect(after({ text: '/deploy it' }, { harness: 'codex' }).at(-1)).toEqual(['$deploy it', undefined]);
  });

  test('changes it when the list could not be read, and says so', () => {
    reads.codex = { status: 'failed' };
    expect(after({ text: '/deploy it' }, { harness: 'codex' }).at(-1)).toEqual(['$deploy it', expect.stringContaining('couldn’t be read')]);
  });

  test('says when Codex has none of its name', () => {
    reads.codex = ready('tidy');
    expect(after({ text: '/deploy it' }, { harness: 'codex' }).at(-1)).toEqual(['$deploy it', expect.stringContaining('Codex has no deploy')]);
  });

  test('knows a name typed by hand with the other sign, and leaves other words alone', () => {
    reads.codex = ready('deploy');
    expect(after({ harness: 'codex', text: '/deploy it' }, { harness: 'claude' }, { text: '/tmp is full' }, { harness: 'codex' })).toEqual([
      ['$deploy it', undefined],
      ['/deploy it', undefined],
      ['/tmp is full', undefined],
      ['/tmp is full', undefined],
    ]);
  });

  test('says a role goes before it on Claude Code', () => {
    expect(after({ text: '/deploy it' }, { first: 'role' }).at(-1)?.[1]).toContain('before the task');
  });
});
