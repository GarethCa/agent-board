import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepInAddress } from './follow-setting';

describe('keepInAddress', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('puts the value in the window’s address, keeping the rest of it, and leaves one that has it alone', () => {
    const page = { href: 'file:///app/index.html?popOut=s1&dock=all#here' };
    const replaceState = vi.fn((_state: unknown, _title: string, address: URL) => (page.href = address.href));
    vi.stubGlobal('location', page);
    vi.stubGlobal('history', { state: null, replaceState });
    keepInAddress('dock', 'off');
    keepInAddress('dock', 'off');
    expect(page.href).toBe('file:///app/index.html?popOut=s1&dock=off#here');
    expect(replaceState).toHaveBeenCalledTimes(1);
  });
});
