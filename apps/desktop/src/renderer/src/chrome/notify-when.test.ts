import { describe, expect, it } from 'vitest';
import { mutedAgentsText } from './notify-when';

describe('Muted agents', () => {
  it('reads None, then counts the agents', () => {
    expect([0, 1, 2].map(mutedAgentsText)).toEqual(['None', '1 agent', '2 agents']);
  });
});
