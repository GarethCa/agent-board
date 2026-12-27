import { expect, test, vi } from 'vitest';
import { createKeptPictures } from './kept-pictures';

const picture = (name: string) => ({ name }) as unknown as ImageBitmap;
const bytes = new Uint8Array([1]);

test('reads and draws a picture once, however often it is asked for', async () => {
  const read = vi.fn(() => Promise.resolve(bytes));
  const pictures = createKeptPictures(read, () => Promise.resolve(picture('drawn')));
  const heard = vi.fn();
  pictures.subscribe(heard);
  expect(pictures.get('a')).toBeUndefined();
  await Promise.all([pictures.load('a'), pictures.load('a')]);
  await pictures.load('a');
  expect(pictures.get('a')).toEqual({ name: 'drawn' });
  expect(read).toHaveBeenCalledTimes(1);
  expect(heard).toHaveBeenCalledTimes(1);
});

test('says an image is gone when there is no copy, or it does not draw', async () => {
  const missing = createKeptPictures(() => Promise.resolve(null), () => Promise.resolve(picture('never')));
  await missing.load('a');
  expect(missing.get('a')).toBe('gone');
  const broken = createKeptPictures(() => Promise.resolve(bytes), () => Promise.reject(new Error('not an image')));
  await broken.load('a');
  expect(broken.get('a')).toBe('gone');
});

test('has the picture a message was sent with, with nothing read', async () => {
  const read = vi.fn(() => Promise.resolve(bytes));
  const pictures = createKeptPictures(read, () => Promise.resolve(picture('drawn')));
  pictures.put('a', picture('sent'));
  await pictures.load('a');
  expect(pictures.get('a')).toEqual({ name: 'sent' });
  expect(read).not.toHaveBeenCalled();
});

test('keeps the ones in use, however many come after them', () => {
  const pictures = createKeptPictures(() => Promise.resolve(null), () => Promise.resolve(picture('drawn')), 2);
  const has = () => ['a', 'b', 'c', 'd', 'e'].map((name) => pictures.get(name) !== undefined);
  pictures.put('a', picture('a'));
  const letGo = pictures.use(['a']);
  const letGoToo = pictures.use(['a']);
  for (const name of ['b', 'c']) pictures.put(name, picture(name));
  expect(has()).toEqual([true, false, true, false, false]);
  letGo();
  pictures.put('d', picture('d'));
  expect(has()).toEqual([true, false, false, true, false]);
  letGoToo();
  pictures.put('e', picture('e'));
  expect(has()).toEqual([false, false, false, true, true]);
});

test('keeps so many, the last ones it was given', () => {
  const pictures = createKeptPictures(() => Promise.resolve(null), () => Promise.resolve(picture('drawn')), 2);
  for (const name of ['a', 'b', 'c']) pictures.put(name, picture(name));
  expect(['a', 'b', 'c'].map((name) => pictures.get(name) !== undefined)).toEqual([false, true, true]);
});
