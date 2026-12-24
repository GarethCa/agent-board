import { createElement, type ChangeEvent, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Slider } from '../ui';
import { drawnChatWidth, endChatWidthPreview, setChatWidth, WIDTH_PLACES } from './chat-width';
import { ChatWidthSlider } from './ChatWidthSlider';

// What the slider hands its input, so a drag can be played on it without a page.
const drawn = vi.hoisted(() => ({ slider: undefined as unknown }));
vi.mock('../ui', () => ({
  Slider: (props: unknown) => {
    drawn.slider = props;
    return null;
  },
}));

const KEY = 'agent-board.chat-width';
const saved = new Map<string, string>();
const widths = () => WIDTH_PLACES.map((place) => drawnChatWidth('column', place, saved.get(KEY)));

/** Column's slider for the board, as the pointer and the keyboard work it. */
function slider() {
  renderToStaticMarkup(createElement(ChatWidthSlider, { look: 'column', place: 'board' }));
  const props = drawn.slider as ComponentProps<typeof Slider>;
  const pointer = {} as Parameters<NonNullable<typeof props.onPointerUp>>[0];
  return {
    press: () => props.onPointerDown?.(pointer),
    move: (width: number) => props.onChange?.({ currentTarget: { valueAsNumber: width } } as ChangeEvent<HTMLInputElement>),
    release: () => props.onPointerUp?.(pointer),
    cancel: () => props.onPointerCancel?.(pointer),
  };
}

describe("a chat's width slider", () => {
  beforeEach(() => {
    saved.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
      removeItem: (key: string) => saved.delete(key),
    });
  });
  afterEach(() => {
    endChatWidthPreview();
    vi.unstubAllGlobals();
  });

  it('stores nothing while it is dragged, and moves its own place alone; the place that follows moves once it is let go', () => {
    const { press, move, release } = slider();
    press();
    move(600);
    move(560);
    expect(saved.size).toBe(0);
    expect(widths()).toEqual([560, undefined]);
    release();
    expect(widths()).toEqual([560, 560]);
  });

  it('keeps each step from the keyboard at once, after a drag too', () => {
    const { press, move, release } = slider();
    move(600);
    expect(widths()).toEqual([600, 600]);
    press();
    release();
    move(620);
    expect(widths()).toEqual([620, 620]);
  });

  it('sets nothing by a drag put back where it began, or one cut off', () => {
    setChatWidth('column', 'fullScreen', 900);
    const before = saved.get(KEY);
    const { press, move, release, cancel } = slider();
    press();
    move(600);
    move(900);
    release();
    press();
    move(600);
    cancel();
    expect(saved.get(KEY)).toBe(before);
    expect(widths()).toEqual([900, 900]);
  });
});
