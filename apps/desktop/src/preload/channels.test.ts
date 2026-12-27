import { describe, expect, it } from 'vitest';
import * as api from './api';

describe('IPC channels', () => {
  it('never uses one name twice', () => {
    const channels = Object.entries(api)
      .filter(([name]) => name.endsWith('_IPC'))
      .flatMap(([, group]) => Object.values(group as Record<string, string>));
    expect(channels.filter((channel, at) => channels.indexOf(channel) !== at)).toEqual([]);
    expect(channels).not.toHaveLength(0);
  });
});
