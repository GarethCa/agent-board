import { expect, it } from 'vitest';
import { defaultWorkers, visualWorkers } from './workers.ts';

it('runs 4 workers on a quiet machine, 3 as the load nears one per core and 2 above it', () => {
  expect(defaultWorkers(0.5, 10)).toBe(4);
  expect(defaultWorkers(7.5, 10)).toBe(4);
  expect(defaultWorkers(7.6, 10)).toBe(3);
  expect(defaultWorkers(10, 10)).toBe(3);
  expect(defaultWorkers(10.1, 10)).toBe(2);
  expect(defaultWorkers(10.1, 16)).toBe(4);
});

it('caps the screenshots at 3 workers unless AGENT_BOARD_E2E_WORKERS sets the count', () => {
  expect(visualWorkers({})).toBe(3);
  expect(visualWorkers({ AGENT_BOARD_E2E_WORKERS: '6' })).toBeUndefined();
});
