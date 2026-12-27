import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { usePendingAction } from './use-pending-action';

// No page to mount on: what the hook sets is kept, in order.
const set = vi.hoisted(() => vi.fn());
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useState: (first: unknown) => [first, set] }));

it('is no longer pending once its action fails, and hands the failure on', async () => {
  let run!: ReturnType<typeof usePendingAction>['run'];
  renderToStaticMarkup(
    createElement(() => {
      run = usePendingAction().run;
      return null;
    }),
  );
  const failure = new Error('no daemon');
  await expect(run(() => Promise.reject(failure))).rejects.toBe(failure);
  expect(set.mock.calls).toEqual([[true], [false]]);
});
