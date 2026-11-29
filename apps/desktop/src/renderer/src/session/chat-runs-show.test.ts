import { describe, expect, it } from 'vitest';
import { chatRunsShowFrom } from './chat-runs-show';

describe("when the chat's Expand all / Collapse all show", () => {
  it('always, unless the setting was saved as on hover', () => {
    expect(chatRunsShowFrom(undefined)).toBe('always');
    expect(chatRunsShowFrom('always')).toBe('always');
    expect(chatRunsShowFrom('nonsense')).toBe('always');
    expect(chatRunsShowFrom('hover')).toBe('hover');
  });
});
