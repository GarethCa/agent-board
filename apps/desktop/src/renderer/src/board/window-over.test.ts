import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { controlsAway, setControlsAway } from './controls-away';
import { addWindowOver, followWindowOver, windowOver } from './window-over';

const element = {} as HTMLElement;
const page = () => {
  const marks = new Map<string, string>();
  return { marks, setAttribute: (name: string, value: string) => void marks.set(name, value), removeAttribute: (name: string) => void marks.delete(name) };
};

afterEach(() => setControlsAway(false));

describe('a window over the board', () => {
  it('marks the page while it is up, and leaves ⌘. as it was', () => {
    const root = page();
    const stop = followWindowOver(root);
    expect(root.marks.size).toBe(0);
    setControlsAway(true);
    const close = addWindowOver({ kind: 'window', element });
    expect(root.marks.get('data-window-over')).toBe('window');
    close();
    expect(root.marks.size).toBe(0);
    expect(controlsAway()).toBe(true);
    stop();
  });

  it('is the pop-up while one is over a session window, whichever opened first', () => {
    const closePopup = addWindowOver({ kind: 'popup', element });
    const closeWindow = addWindowOver({ kind: 'window', element });
    expect(windowOver()?.kind).toBe('popup');
    closePopup();
    expect(windowOver()?.kind).toBe('window');
    closeWindow();
    expect(windowOver()).toBeUndefined();
  });
});

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

describe('every window the board draws over itself', () => {
  it.each([
    ['board/AgentPopup.tsx', "useOverBoard(placed, 'popup')"],
    ['session/AgentSessionWindow.tsx', "useOverBoard(root, 'window')"],
    // Popped out, it is an OS window of its own, over no board.
    ['session/SessionWindow.tsx', "useOverBoard(root, placement === 'board' ? 'window' : undefined)"],
  ])('says so, and which kind it is: %s', (file, says) => {
    expect(read(file)).toContain(says);
  });
});

describe('what fades under a window', () => {
  it('is every control of the board and of a view, not those in the window, and the dock only under a pop-up', () => {
    const rules = read('chrome/chrome.css').replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]*data-window-over[^{]*/g);
    expect(rules?.map((rule) => rule.trim().split(',\n'))).toEqual([
      [
        ":root[data-window-over] :is(.board-control, .view-control):not(:is([data-testid='agent-popup'], [data-testid='session-window']) *, .session-dock)",
        ":root[data-window-over='popup'] .session-dock",
        ':root[data-window-over] .needs-you',
      ],
    ]);
  });

  it.each(['board/HuddleBoard.tsx', 'crews/PrefabBoard.tsx', 'flowboard/FlowBoard.tsx', 'flowboard/FlowGuide.tsx', 'onboarding/SampleBoard.tsx'])('has the bars of %s, which ⌘. leaves', (file) => {
    expect(read(file)).toContain('view-control');
  });
});
