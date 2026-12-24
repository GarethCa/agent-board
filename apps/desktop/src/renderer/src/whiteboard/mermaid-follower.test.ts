import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MermaidDrawing } from '../../../shared/mermaid';
import { createMermaidFollower, PAUSE_MS, QUIET_MS, WAIT_MS, type MermaidFollowerOptions } from './mermaid-follower';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const picture = (name: string) => ({ url: `agent-board-image://${name}.svg`, width: 10, height: 10 });
const drawer = () => vi.fn((source: string): Promise<MermaidDrawing> => Promise.resolve(source.startsWith('bad') ? { error: `wrong: ${source}` } : picture(source)));
const follow = (draw: MermaidFollowerOptions['draw'], withdraw = () => {}) => createMermaidFollower({ draw, withdraw });
const settle = () => vi.advanceTimersByTimeAsync(PAUSE_MS);

it('draws at once, then as typing pauses', async () => {
  const draw = drawer();
  const follower = follow(draw);
  follower.follow('one', 'light');
  expect(draw).toHaveBeenCalledTimes(1);
  follower.follow('two', 'light');
  follower.follow('three', 'light');
  await settle();
  expect(draw.mock.calls).toEqual([['one', 'light'], ['three', 'light']]);
  expect(follower.shown().picture).toEqual(picture('three'));
});

it('keeps the last good drawing while the source has a mistake, and says what it is until it is put right', async () => {
  const follower = follow(drawer());
  follower.follow('good', 'light');
  await settle();
  follower.follow('bad', 'light');
  await vi.advanceTimersByTimeAsync(QUIET_MS);
  expect(follower.shown()).toMatchObject({ picture: picture('good'), error: 'wrong: bad' });
  follower.follow('better', 'light');
  await settle();
  expect(follower.shown()).toEqual({ picture: picture('better'), load: 0 });
});

it('says what is wrong only once typing has rested a while, and leaves what it said until then', async () => {
  const follower = follow(drawer());
  follower.follow('good', 'light');
  await settle();
  for (const half of ['bad 1', 'bad 2', 'bad 3']) {
    follower.follow(half, 'light');
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(follower.shown()).toEqual({ picture: picture('good'), load: 0 });
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(follower.shown().error).toBe('wrong: bad 3');
  follower.follow('bad 4', 'light');
  await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
  expect(follower.shown().error).toBe('wrong: bad 3');
  // Put right, or emptied, before then, it never says it.
  follower.follow('better', 'light');
  await vi.advanceTimersByTimeAsync(QUIET_MS);
  expect(follower.shown()).toEqual({ picture: picture('better'), load: 0 });
  follower.follow('bad 5', 'light');
  await settle();
  follower.follow('', 'light');
  await vi.advanceTimersByTimeAsync(QUIET_MS);
  expect(follower.shown()).toEqual({ load: 0 });
});

it('says at once what is wrong with a source nobody is typing', async () => {
  const follower = follow(drawer());
  follower.follow('bad', 'light');
  await vi.advanceTimersByTimeAsync(0);
  expect(follower.shown().error).toBe('wrong: bad');
});

it('shows nothing for an empty source, nor an answer that comes too late', async () => {
  const answers: ((drawing: MermaidDrawing) => void)[] = [];
  const follower = follow(() => new Promise((resolve) => answers.push(resolve)));
  follower.follow('one', 'light');
  follower.follow('two', 'light');
  await settle();
  answers[1]!(picture('two'));
  answers[0]!(picture('one'));
  await settle();
  expect(follower.shown().picture).toEqual(picture('two'));
  follower.follow(' \n', 'light');
  expect(follower.shown().picture).toBeUndefined();
});

it('draws again at once in the other look, and once more for a picture that was dropped', async () => {
  const draw = drawer();
  const follower = follow(draw);
  follower.follow('one', 'light');
  follower.follow('one', 'dark');
  expect(draw).toHaveBeenLastCalledWith('one', 'dark');
  await settle();
  follower.pictureLost();
  follower.pictureLost();
  await settle();
  expect(draw).toHaveBeenCalledTimes(3);
  expect(follower.shown().load).toBe(1);
});

it('says so when the drawing never comes back', async () => {
  const follower = follow(() => Promise.reject(new Error('gone')));
  follower.follow('one', 'light');
  await settle();
  expect(follower.shown().error).toBe("This couldn't be drawn.");
});

it('wants no drawing once it is emptied or no longer shown', () => {
  const withdraw = vi.fn();
  const follower = follow(drawer(), withdraw);
  follower.follow('one', 'light');
  expect(withdraw).not.toHaveBeenCalled();
  follower.follow('', 'light');
  expect(withdraw).toHaveBeenCalledTimes(1);
  follower.stop();
  expect(withdraw).toHaveBeenCalledTimes(2);
});

it('says it waits once a drawing has taken over a second, over the last good one, until there is an answer', async () => {
  const answers: ((drawing: MermaidDrawing) => void)[] = [];
  const follower = follow(() => new Promise((resolve) => answers.push(resolve)));
  follower.follow('one', 'light');
  await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
  expect(follower.shown().waiting).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(follower.shown()).toEqual({ waiting: true, load: 0 });
  answers[0]!(picture('one'));
  await settle();
  expect(follower.shown()).toEqual({ picture: picture('one'), load: 0 });
  follower.follow('two', 'light');
  await vi.advanceTimersByTimeAsync(PAUSE_MS + WAIT_MS);
  expect(follower.shown()).toEqual({ picture: picture('one'), waiting: true, load: 0 });
  // Typed over, it still waits; emptied, or with an answer, it doesn't.
  follower.follow('three', 'light');
  await settle();
  expect(follower.shown().waiting).toBe(true);
  answers[2]!({ error: 'wrong' });
  await vi.advanceTimersByTimeAsync(2 * WAIT_MS);
  expect(follower.shown()).toEqual({ picture: picture('one'), error: 'wrong', load: 0 });
  follower.follow('four', 'light');
  follower.follow('', 'light');
  await vi.advanceTimersByTimeAsync(2 * WAIT_MS);
  expect(follower.shown()).toEqual({ load: 0 });
});

it('has a stopped source tried again only by a click, once, and says so when it is stopped again', async () => {
  const answers: ((drawing: MermaidDrawing) => void)[] = [];
  const draw = vi.fn((): Promise<MermaidDrawing> => new Promise((resolve) => answers.push(resolve)));
  const follower = follow(draw);
  const stopped = { error: 'too long', stopped: true } as const;
  follower.follow('slow', 'light');
  answers[0]!(stopped);
  await settle();
  expect(follower.shown()).toEqual({ ...stopped, load: 0 });
  // Shown again as it was, it asks for nothing.
  follower.follow('slow', 'light');
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(draw).toHaveBeenCalledTimes(1);
  follower.again();
  follower.again();
  expect(follower.shown()).toEqual({ waiting: true, load: 0 });
  expect(draw.mock.calls).toEqual([['slow', 'light'], ['slow', 'light', true]]);
  answers[1]!(stopped);
  await settle();
  expect(follower.shown()).toEqual({ ...stopped, load: 0 });
  follower.again();
  answers[2]!(picture('slow'));
  await settle();
  expect(follower.shown()).toEqual({ picture: picture('slow'), load: 0 });
});

it('tries nothing again but a stopped source, and not once another is typed', async () => {
  const draw = vi.fn((source: string): Promise<MermaidDrawing> => Promise.resolve(source === 'slow' ? { error: 'too long', stopped: true } : { error: 'wrong' }));
  const follower = follow(draw);
  follower.again();
  follower.follow('bad', 'light');
  await settle();
  follower.again();
  expect(draw).toHaveBeenCalledTimes(1);
  follower.follow('slow', 'light');
  await settle();
  follower.follow('new', 'light');
  follower.again();
  await settle();
  expect(draw.mock.calls).toEqual([['bad', 'light'], ['slow', 'light'], ['new', 'light']]);
});
