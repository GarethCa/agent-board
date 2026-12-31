import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { readSkills } from './agent-skills';
import { useSkillList, type BoxSkills } from './use-skill-list';

const inTerminal = vi.fn<(command: string) => Promise<string | undefined>>(() => Promise.resolve(undefined));

type Step = (skills: BoxSkills, box: { text: string; type(after: string): void; send(): void }) => void;

/** What a box holds, and whether its list is open, after each step: each is taken once the one before has been drawn. */
function after(...steps: Step[]): { text: string; open: boolean }[] {
  const seen: { text: string; open: boolean }[] = [];
  const field = { current: null };
  function Box() {
    const [at, setAt] = useState(0);
    const [drawn, setDrawn] = useState(-1);
    const [text, setText] = useState('');
    const skills = useSkillList({ of: 'one', harness: 'claude', sends: true, offered: true, text, setText, field, inTerminal });
    seen[at] = { text, open: skills.view !== undefined };
    const step = steps[at];
    if (drawn !== at) setDrawn(at);
    else if (step !== undefined) {
      setAt(at + 1);
      const type = (next: string) => {
        skills.changed(next, false);
        setText(next);
      };
      // Sending empties the box without a change event.
      step(skills, { text, type, send: () => setText('') });
    }
    return null;
  }
  renderToStaticMarkup(createElement(Box));
  return seen.slice(1);
}

describe("a message box's list", () => {
  test('opens at the next / after a message is sent, with nothing of that one behind it', () => {
    const steps = after(
      (_, box) => box.type('the shop'),
      (skills) => skills.open(),
      (_, box) => box.type('/compact the shop'),
      (_, box) => box.send(),
      (_, box) => box.type('/'),
      (skills) => skills.view?.onClose(),
    );
    expect(steps).toEqual([
      { text: 'the shop', open: false },
      { text: '/ the shop', open: true },
      { text: '/compact the shop', open: true },
      { text: '', open: false },
      { text: '/', open: true },
      { text: '/', open: false },
    ]);
  });

  test('opens at the next / after one shut by Esc is sent', () => {
    const steps = after(
      (_, box) => box.type('/x'),
      (skills) => skills.view?.onClose(),
      (_, box) => box.send(),
      (_, box) => box.type('/c'),
    );
    expect(steps.map((step) => step.open)).toEqual([true, false, false, true]);
  });

  test('gives the box back as it was when + is taken back', () => {
    expect(after((_, box) => box.type('the shop'), (skills) => skills.open(), (skills) => skills.view?.onClose()).at(-1)).toEqual({ text: 'the shop', open: false });
  });
});

describe('Backspace right after a name', () => {
  /** Backspace with the caret at the end of the box; whether the list took it. */
  const backspace = (skills: BoxSkills, text: string) => {
    const box = { selectionStart: text.length, selectionEnd: text.length, value: text };
    const event = { key: 'Backspace', currentTarget: box, nativeEvent: { key: 'Backspace' }, preventDefault: () => {} };
    return skills.takes(event as unknown as Parameters<BoxSkills['takes']>[0]);
  };

  beforeAll(async () => {
    const tidy = { name: 'tidy', description: null, expects: null, from: 'project' };
    vi.stubGlobal('window', { agentBoard: { agents: { skills: () => Promise.resolve([tidy]), skillUses: () => Promise.resolve([]) } } });
    await readSkills('one');
  });

  test('takes a picked one off whole, and lists them again', () => {
    let took: boolean | undefined;
    const steps = after(
      (_, box) => box.type('/tidy'),
      (skills) => skills.view?.onPick(0),
      (skills, box) => (took = backspace(skills, box.text)),
    );
    expect(took).toBe(true);
    expect(steps.slice(-2)).toEqual([
      { text: '/tidy ', open: false },
      { text: '/', open: true },
    ]);
  });

  test('is the box\'s own after one typed by hand', () => {
    let took: boolean | undefined;
    after(
      (_, box) => box.type('/tidy '),
      (skills, box) => (took = backspace(skills, box.text)),
    );
    expect(took).toBe(false);
  });
});

describe('a command only Terminal shows', () => {
  beforeAll(async () => {
    vi.stubGlobal('window', { agentBoard: { agents: { skills: () => Promise.resolve([]), skillUses: () => Promise.resolve([]) } } });
    await readSkills('one');
  });

  test('is typed there when picked, and stays in the box until it is', () => {
    const steps = after(
      (_, box) => box.type('/config'),
      (skills) => skills.view?.onPick(0),
    );
    expect(inTerminal.mock.calls).toEqual([['/config']]);
    expect(steps.at(-1)).toEqual({ text: '/config', open: true });
  });

  test('is not listed while the box holds words, which going there would lose', () => {
    let found: string[] | undefined;
    after(
      (_, box) => box.type('the shop'),
      (skills) => skills.open(),
      (_, box) => box.type('/config the shop'),
      (skills) => (found = skills.view?.rows.map((row) => row.entry.name)),
    );
    expect(found).toEqual([]);
  });
});
