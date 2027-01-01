import { describe, expect, it } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { leaveLinks } from './link-refresh';

describe('leaveLinks', () => {
  it('tells the terminal the pointer left its screen, and no element around it', () => {
    const screen = new EventTarget();
    const heard: { type: string; bubbles: boolean }[] = [];
    screen.addEventListener('mouseleave', ({ type, bubbles }) => heard.push({ type, bubbles }));
    const element = { querySelector: (selector: string) => (selector === '.xterm-screen' ? screen : null) };
    leaveLinks({ element } as unknown as Terminal);
    expect(heard).toEqual([{ type: 'mouseleave', bubbles: false }]);
  });

  it('does nothing for a terminal not open yet', () => {
    expect(() => leaveLinks({ element: undefined } as Terminal)).not.toThrow();
  });
});
