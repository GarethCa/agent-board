import { describe, expect, it, vi } from 'vitest';
import { runPending } from './use-pending-action';

describe('a pending action', () => {
  it('is pending from the press until its action lands', async () => {
    let land!: () => void;
    const setPending = vi.fn();
    runPending(() => new Promise<void>((resolve) => (land = resolve)), setPending);
    expect(setPending.mock.calls).toEqual([[true]]);
    await Promise.resolve();
    expect(setPending.mock.calls).toEqual([[true]]);
    land();
    await vi.waitFor(() => expect(setPending.mock.calls).toEqual([[true], [false]]));
  });

  it('is no longer pending once its action fails, and hands the failure on', async () => {
    const setPending = vi.fn();
    const failure = new Error('no daemon');
    await expect(runPending(() => Promise.reject(failure), setPending)).rejects.toBe(failure);
    expect(setPending.mock.calls).toEqual([[true], [false]]);
  });
});
