import { describe, expect, it } from 'vitest';
import { backToTerminal, hearsTerminalToggle, terminalToggleTarget, viewSeen } from './terminal-toggle';

describe("whether a body's view can be seen", () => {
  it('is so while it is shown and nothing covers it', () => {
    expect(viewSeen({ shown: true, covered: false })).toBe(true);
  });

  it('is not while its Review or Activity covers it, or it is hidden', () => {
    expect(viewSeen({ shown: true, covered: true })).toBe(false);
    expect(viewSeen({ shown: false, covered: false })).toBe(false);
  });
});

describe('who hears ⌥⌘T', () => {
  const shownWindow = { agentWindow: true, hasAgent: true, seen: true };

  it("is an agent's own window under the Simplified design, its view seen", () => {
    expect(hearsTerminalToggle(shownWindow)).toBe(true);
  });

  it('is not one whose view cannot be seen, a pop-up or an expanded tile, or a shell', () => {
    expect(hearsTerminalToggle({ ...shownWindow, seen: false })).toBe(false);
    expect(hearsTerminalToggle({ ...shownWindow, agentWindow: false })).toBe(false);
    expect(hearsTerminalToggle({ ...shownWindow, hasAgent: false })).toBe(false);
  });
});

describe('where ⌥⌘T goes', () => {
  it('from the chat or the timeline, to the terminal', () => {
    expect(terminalToggleTarget(true, 'timeline', 'chat')).toBe('terminal');
  });

  it('from the terminal, back to the view last shown', () => {
    expect(terminalToggleTarget(false, 'timeline', 'chat')).toBe('timeline');
  });

  it('from the terminal, with neither shown yet, to the conversation as Settings shows it', () => {
    expect(terminalToggleTarget(false, undefined, 'timeline')).toBe('timeline');
    expect(terminalToggleTarget(false, undefined, 'chat')).toBe('chat');
  });
});

describe('a pick back to the terminal', () => {
  it('is one from the chat or the timeline to the terminal, which then takes the keyboard', () => {
    expect(backToTerminal('chat', 'terminal')).toBe(true);
    expect(backToTerminal('timeline', 'terminal')).toBe(true);
  });

  it('is none to the chat, nor a pick of the terminal it already shows', () => {
    expect(backToTerminal('terminal', 'chat')).toBe(false);
    expect(backToTerminal('chat', 'timeline')).toBe(false);
    expect(backToTerminal('terminal', 'terminal')).toBe(false);
  });
});
