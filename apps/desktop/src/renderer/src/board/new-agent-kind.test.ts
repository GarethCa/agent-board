import { describe, expect, it } from 'vitest';
import { huddleParams, kindHint, kindOptions, kindToRemember, rememberedKindFrom } from './new-agent-kind';

describe('the New agent sheet’s kind', () => {
  it('offers Huddle first, then Plain agent, then Crew where a crew can start', () => {
    expect(kindOptions(true).map((option) => option.label)).toEqual(['Huddle', 'Plain agent', 'Crew']);
    expect(kindOptions(false).map((option) => option.label)).toEqual(['Huddle', 'Plain agent']);
  });

  it('opens on Huddle, or on Crew when a crew was last started from it', () => {
    expect(rememberedKindFrom(null)).toBe('huddle');
    expect(rememberedKindFrom('huddle')).toBe('huddle');
    expect(rememberedKindFrom('crew')).toBe('crew');
    // What an older sheet kept (a plain start, a solo agent or a ticket) opens on Huddle now.
    expect(rememberedKindFrom('agent')).toBe('huddle');
    expect(rememberedKindFrom('solo')).toBe('huddle');
    expect(rememberedKindFrom('ticket')).toBe('huddle');
    expect(rememberedKindFrom('plain')).toBe('huddle');
    expect(rememberedKindFrom('anything else')).toBe('huddle');
  });

  it('never remembers Plain agent: starting a huddle or a plain agent keeps Huddle, a crew keeps Crew', () => {
    expect(kindToRemember('huddle')).toBe('huddle');
    expect(kindToRemember('plain')).toBe('huddle');
    expect(kindToRemember('crew')).toBe('crew');
    expect(rememberedKindFrom(kindToRemember('plain'))).toBe('huddle');
  });

  it('says under its switch what the kind picked starts', () => {
    expect(kindHint('huddle')).toBe('One agent with a board of its own for the helpers it starts.');
    expect(kindHint('plain')).toBe('One plain agent.');
    expect(kindHint('crew')).toBe('Several agents from a prefab.');
  });

  it('starts a huddle of its own as it first opens, and under Huddle alone, a role or not', () => {
    // A sheet that has kept nothing opens on Huddle, and what it starts there is a huddle's chat.
    expect(huddleParams(rememberedKindFrom(null))).toEqual({ huddleChat: true });
    expect(huddleParams('huddle')).toEqual({ huddleChat: true });
    expect(huddleParams('plain')).toEqual({});
  });
});
