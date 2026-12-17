import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXED_MODELS, type HarnessModels } from '@agent-board/daemon/protocol';

const LIVE: HarnessModels = { ...FIXED_MODELS, codex: { models: [{ name: 'gpt-deep', efforts: ['low', 'high', 'ultra'] }], efforts: ['low', 'high'] } };

/** The store as a window opens, reading its models from `models`. */
async function opened(models: () => Promise<HarnessModels>) {
  vi.stubGlobal('window', { agentBoard: { agents: { models } } });
  vi.resetModules();
  return import('./harness-models');
}

afterEach(() => vi.unstubAllGlobals());

describe('the names a model picker lists', () => {
  it('are the models offered, and the one picked already when it isn’t among them', async () => {
    const { modelNames } = await opened(async () => LIVE);
    expect(modelNames(LIVE, 'codex', null)).toEqual(['gpt-deep']);
    expect(modelNames(LIVE, 'codex', 'gpt-deep')).toEqual(['gpt-deep']);
    expect(modelNames(LIVE, 'codex', 'gpt-5-codex')).toEqual(['gpt-deep', 'gpt-5-codex']);
  });
});

describe('the models each harness offers', () => {
  it('are the fixed ones until the daemon answers, then the daemon’s', async () => {
    const { currentHarnessModels, refreshHarnessModels } = await opened(async () => LIVE);
    expect(currentHarnessModels().codex.models.map((model) => model.name)).toEqual(['gpt-5-codex', 'gpt-5']);
    await refreshHarnessModels();
    expect(currentHarnessModels().codex.models.map((model) => model.name)).toEqual(['gpt-deep']);
  });

  it('stay as last known when the daemon can’t be asked', async () => {
    const models = vi.fn(async () => LIVE);
    const { currentHarnessModels, refreshHarnessModels } = await opened(models);
    await refreshHarnessModels();
    models.mockRejectedValueOnce(new Error('daemon gone'));
    await refreshHarnessModels();
    expect(currentHarnessModels()).toEqual(LIVE);
  });

  it('are the same object while nothing changed, so nothing is drawn again', async () => {
    const { currentHarnessModels, refreshHarnessModels } = await opened(async () => structuredClone(LIVE));
    await refreshHarnessModels();
    const before = currentHarnessModels();
    await refreshHarnessModels();
    expect(currentHarnessModels()).toBe(before);
  });
});
