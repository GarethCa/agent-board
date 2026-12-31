import { describe, expect, it } from 'vitest';
import { captainKeyDoes, panelAfter } from './use-master-panel';

type Step = Parameters<typeof panelAfter>[1];
const after = (...steps: Step[]) => steps.reduce(panelAfter, { open: false, reopens: false }).open;

describe('the Captain’s panel as the controls go and come back', () => {
  it('closes with them, and opens again only if it was open', () => {
    expect(after('open', 'away')).toBe(false);
    expect(after('open', 'away', 'back')).toBe(true);
    expect(after('away', 'back')).toBe(false);
  });

  it('stays closed once closed by hand while they are away', () => {
    expect(after('open', 'away', 'open', 'close', 'back')).toBe(false);
    expect(after('open', 'away', 'toggle', 'toggle', 'back')).toBe(false);
  });

  it('stays open when opened by hand while they are away', () => {
    expect(after('away', 'open', 'back')).toBe(true);
  });
});

describe('⌘⇧M', () => {
  it('opens the panel, and shuts it from inside', () => {
    expect(captainKeyDoes(true, false)).toBe('open');
    expect(captainKeyDoes(true, true)).toBe('close');
  });

  it('only offers to turn the Captain on while it is off', () => {
    expect(captainKeyDoes(false, false)).toBe('offer');
    expect(captainKeyDoes(false, true)).toBe('offer');
  });
});

describe('the Captain turned off', () => {
  it('shuts the panel for good: neither the controls coming back nor the switch opens it', () => {
    expect(after('open', 'close', 'back')).toBe(false);
    expect(after('open', 'away', 'close', 'back')).toBe(false);
  });
});
