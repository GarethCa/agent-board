import { describe, expect, it } from 'vitest';
import { drawPromptBox, drawResumeMenu, drawTrustScreen } from '@agent-board/fake-harness';
import { answerResumeMenu, readResumeScreen } from '../src/resume-screen.ts';

/** As `screenLines` gives them: box drawing taken out. */
const shown = (...lines: string[]) => lines.map((line) => line.replaceAll('─', ''));
const menu = (on: 'summary' | 'full' = 'summary') => shown(...drawResumeMenu(on));

describe("a resumed Claude's screen", () => {
  it("is its resume menu, with the row its pointer is on", () => {
    expect(readResumeScreen(menu())).toMatchObject({ kind: 'resume', on: 'summary' });
    expect(readResumeScreen(menu('full'))).toMatchObject({ kind: 'resume', on: 'full' });
  });

  it.each([
    ['worded a little differently', ['❯ Resume from a summary', '  Resume the whole session']],
    ['its rows the other way round, with a third', ['  1. Resume full session', '❯ 2. Resume from summary', "  3. Don't ask again"]],
  ])('is its resume menu, %s', (_how, lines) => {
    expect(readResumeScreen(lines)).toMatchObject({ kind: 'resume', on: 'summary' });
  });

  it('is the resume menu on neither row, its pointer on a third', () => {
    expect(readResumeScreen(['  1. Resume from summary', '  2. Resume full session', "❯ 3. Don't ask again"])).toMatchObject({ kind: 'resume', on: 'other' });
  });

  it.each([
    ['in other words', shown(...drawResumeMenu('summary', true))],
    ['with only one of its rows', ['❯ 1. Resume from summary', '  2. Start again']],
    ['the folder-trust screen', shown(...drawTrustScreen('/tmp/a'))],
  ])('is some other menu: %s', (_what, lines) => {
    expect(readResumeScreen(lines).kind).toBe('menu');
  });

  it("is its prompt, empty, though the conversation above quotes the menu", () => {
    expect(readResumeScreen([...menu(), '', ...shown(...drawPromptBox())]).kind).toBe('prompt');
    expect(readResumeScreen(['', '❯ Try "fix lint errors"', '']).kind).toBe('prompt');
  });

  it.each([
    ['a line of something loading', ['Loading…']],
    ['a dialog whose pointer is not known', ['▶ Allow', '  Deny']],
  ])('is not the resume menu to answer where it is not the last thing drawn: %s below it', (_what, below) => {
    expect(readResumeScreen([...menu(), ...below]).kind).toBe('menu');
  });

  it.each([
    ['the resume menu', ['❯ 1. Resume from summary', '  2. Resume full session']],
    ['another menu', ['❯ 1. Yes', '  2. No', '', 'Enter to confirm · Esc to cancel']],
    ['one whose pointer is not known', ['▶ 1. Yes', '  2. No', '  3. Later']],
    ['one with no numbers, whose pointer is not known', ['▶ Yes', '  No', '', 'Enter to confirm']],
  ])('is a menu to leave alone with an empty prompt above it, quoted or real: %s', (_what, below) => {
    // A reply that quotes a prompt over a menu, and a prompt whose status line reads as one, look the same here.
    expect(readResumeScreen(['⏺ The screen then shows its prompt:', '', '❯', '', 'and nothing else.', '', ...below]).kind).toBe('menu');
    expect(readResumeScreen(['', '❯', '', ...below]).kind).toBe('menu');
  });

  it('is neither with text at the prompt, or no prompt drawn yet', () => {
    expect(readResumeScreen(['', '❯ Carry on', '']).kind).toBe('other');
    expect(readResumeScreen(['> Run the tests', 'Done.']).kind).toBe('other');
    expect(readResumeScreen([]).kind).toBe('other');
  });
});

describe('answering the resume menu', () => {
  /** A menu that hears the arrows, unless `stuck`, and the keys written to it. */
  const terminal = (first: 'summary' | 'full', stuck = false) => {
    let on = first;
    const keys: string[] = [];
    return {
      keys,
      screen: async () => menu(on),
      write: (key: string) => {
        keys.push(key);
        if (!stuck && key !== '\r') on = key === '\x1b[B' ? 'full' : 'summary';
      },
      wait: async () => {},
    };
  };

  it.each([
    ['summary', 'summary', ['\r']],
    ['summary', 'full', ['\x1b[B', '\r']],
    ['full', 'summary', ['\x1b[A', '\r']],
  ] as const)('from the %s row, picks the %s row', async (from, row, keys) => {
    const at = terminal(from);
    expect(await answerResumeMenu(at, row)).toBe(true);
    expect(at.keys).toEqual(keys);
  });

  it('never presses Enter with the pointer elsewhere', async () => {
    const at = terminal('full', true);
    expect(await answerResumeMenu(at, 'summary')).toBe(false);
    expect(at.keys).toEqual(['\x1b[A']);
  });

  it('presses nothing on any other screen', async () => {
    const keys: string[] = [];
    expect(await answerResumeMenu({ screen: async () => shown(...drawPromptBox()), write: (key) => keys.push(key) }, 'summary')).toBe(false);
    expect(keys).toEqual([]);
  });
});
