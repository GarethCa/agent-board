import { describe, expect, test, vi } from 'vitest';
import { inSight, showPromptIn } from './prompt-seen';

const view = { top: 100, bottom: 500 };

describe('whether a prompt is in sight', () => {
  test('all of it, or half of it, shows', () => {
    expect(inSight({ top: 200, bottom: 300 }, view)).toBe(true);
    expect(inSight({ top: 450, bottom: 550 }, view)).toBe(true);
  });

  test('a sliver at the edge is out of sight, and so is none of it', () => {
    expect(inSight({ top: 480, bottom: 580 }, view)).toBe(false);
    expect(inSight({ top: 600, bottom: 700 }, view)).toBe(false);
    expect(inSight({ top: 0, bottom: 90 }, view)).toBe(false);
  });

  test('one taller than the chat counts once it fills half of it', () => {
    expect(inSight({ top: 250, bottom: 1250 }, view)).toBe(true);
    expect(inSight({ top: 400, bottom: 1400 }, view)).toBe(false);
  });
});

describe('going back to the prompt', () => {
  /** The button in a window whose chat draws `prompt`. */
  const buttonOver = (prompt: object | null) => ({ closest: () => ({ querySelector: () => ({ querySelector: () => prompt }) }) }) as unknown as HTMLElement;

  test('scrolls to it and gives it the keyboard, as the button pressed goes', () => {
    const prompt = { scrollIntoView: vi.fn(), focus: vi.fn() };
    expect(showPromptIn(buttonOver(prompt))).toBe(true);
    expect(prompt.scrollIntoView).toHaveBeenCalledWith({ block: 'end' });
    expect(prompt.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  test('says so when the chat draws none', () => {
    expect(showPromptIn(buttonOver(null))).toBe(false);
  });
});
