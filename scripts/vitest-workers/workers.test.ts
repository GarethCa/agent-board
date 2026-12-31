import { describe, expect, it } from 'vitest';
import { chooseWorkers, type WorkerInputs } from './workers.ts';

const base: WorkerInputs = {
  cores: 10,
  load: 1,
  processCount: 300,
  processLimit: 2666,
  override: undefined,
};

describe('worker caps in the Vitest configs', () => {
  it('applies the chosen counts to the projects of the package config and the root config', async () => {
    const { packageConfig, workerCounts } = await import('../../vitest.shared.ts');
    const { default: root } = await import('../../vitest.config.ts');
    const counts = workerCounts();
    const caps = (config: typeof root) => ((config.test?.projects ?? []) as { test: { name: string; maxWorkers: number } }[]).map((p) => [p.test.name, p.test.maxWorkers]);
    const unitAndProcesses = [
      ['unit', counts.unit],
      ['processes', counts.processes],
    ];
    expect(caps(packageConfig())).toEqual(unitAndProcesses);
    // The root's server suite starts daemons and terminals, as the processes project does, and shares its cap.
    expect(caps(root)).toEqual([...unitAndProcesses, ['server', counts.processes]]);
  });
});

describe('waits in the Vitest configs', () => {
  it('get the longer limit in every project but unit', async () => {
    const { packageConfig, PROCESS_TEST_LIMITS } = await import('../../vitest.shared.ts');
    const { default: root } = await import('../../vitest.config.ts');
    const projects = [root, packageConfig()].flatMap((config) => (config.test?.projects ?? []) as { test: { name: string } }[]);
    const processes = projects.filter((project) => project.test.name !== 'unit');
    expect(processes.map((project) => project.test.name)).toEqual(['processes', 'server', 'processes']);
    for (const project of processes) expect(project.test).toMatchObject(PROCESS_TEST_LIMITS);
  });
});

describe('workerSettings', () => {
  it('gives the projects different group orders, so unequal worker counts are a valid config', async () => {
    const { workerSettings } = await import('../../vitest.shared.ts');
    const counts = { unit: 9, processes: 3, why: 'test' };
    const unit = workerSettings(counts, 'unit');
    const processes = workerSettings(counts, 'processes');
    expect(unit.maxWorkers).not.toBe(processes.maxWorkers);
    expect(unit.sequence.groupOrder).not.toBe(processes.sequence.groupOrder);
  });
});

describe('chooseWorkers', () => {
  it('caps the processes project at 3 on an idle machine and leaves unit at cores - 1', () => {
    expect(chooseWorkers(base)).toMatchObject({ unit: 9, processes: 3 });
  });

  it('backs the unit project off as the load rises', () => {
    expect(chooseWorkers({ ...base, load: 8 }).unit).toBe(2);
  });

  it('keeps the processes project at 3 on a busy machine: its workers mostly wait on the processes they start', () => {
    for (const load of [6, 8, 12, 30]) expect(chooseWorkers({ ...base, load }).processes).toBe(3);
  });

  it('never goes below one unit worker, even when the load exceeds the cores', () => {
    expect(chooseWorkers({ ...base, load: 40 })).toMatchObject({
      unit: 1,
      processes: 3,
    });
  });

  it('gives the processes project no more workers than cores - 1', () => {
    expect(chooseWorkers({ ...base, cores: 2 }).processes).toBe(1);
    expect(chooseWorkers({ ...base, cores: 3 }).processes).toBe(2);
  });

  it('still cuts the processes project on a busy machine near the process limit', () => {
    expect(chooseWorkers({ ...base, load: 12, processCount: 2400 }).processes).toBe(1);
  });

  it('cuts the processes project when the user is near the process limit', () => {
    const out = chooseWorkers({ ...base, processCount: 2400 });
    expect(out.processes).toBe(1);
    expect(out.unit).toBeLessThan(9);
    expect(out.why).toContain('2400/2666');
  });

  it('treats a NaN load as idle rather than returning NaN workers', () => {
    expect(chooseWorkers({ ...base, load: Number.NaN })).toMatchObject({ unit: 9, processes: 3 });
  });

  it('says so when only the unit project is cut by the process limit', () => {
    const out = chooseWorkers({ ...base, processCount: 2000, processLimit: 2666 });
    expect(out.processes).toBe(3);
    expect(out.unit).toBeLessThan(9);
    expect(out.why).toContain('2000/2666');
  });

  it('ignores the process count when it is unknown', () => {
    expect(
      chooseWorkers({ ...base, processCount: null, processLimit: null }),
    ).toMatchObject({ unit: 9, processes: 3 });
  });

  it('lets AGENT_BOARD_VITEST_WORKERS override both projects', () => {
    expect(chooseWorkers({ ...base, override: '5' })).toMatchObject({
      unit: 5,
      processes: 5,
    });
  });

  it('ignores an invalid override', () => {
    expect(chooseWorkers({ ...base, override: 'lots' })).toMatchObject({
      unit: 9,
      processes: 3,
    });
    expect(chooseWorkers({ ...base, override: '0' })).toMatchObject({
      unit: 9,
      processes: 3,
    });
  });
});
