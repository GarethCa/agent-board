// The models Codex lists in its own cache, as the board offers them: never the real `~/.codex`, always a temp home.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createHarnessModels, MAX_CATALOG_BYTES } from '../src/codex-models.ts';
import { codexModel, tempDataDir, writeCodexModels } from './helpers.ts';

const FIXED = {
  models: [
    { name: 'gpt-5-codex', efforts: ['low', 'medium', 'high', 'xhigh'] },
    { name: 'gpt-5', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ],
  efforts: ['low', 'medium', 'high', 'xhigh'],
};

/** What is offered for Codex with `content` as its cache: text as it is, anything else as JSON. */
function offered(content: unknown) {
  const home = tempDataDir();
  writeCodexModels(home, content);
  return createHarnessModels({ HOME: home })().codex;
}

describe('the models Codex lists', () => {
  it('are the ones it marks to list, in its order, each with its own levels', () => {
    expect(
      offered({
        models: [
          codexModel('terra', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], { priority: 3 }),
          codexModel('luna', ['low', 'medium', 'high', 'max'], { priority: 2 }),
          codexModel('reserve', ['low'], { priority: 1, visibility: 'hide' }),
        ],
      }),
    ).toEqual({
      models: [
        { name: 'luna', efforts: ['low', 'medium', 'high', 'max'] },
        { name: 'terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
      ],
      // With no model picked, or one typed, the levels every listed model takes.
      efforts: ['low', 'medium', 'high', 'max'],
    });
  });

  it('come from CODEX_HOME where that is set', () => {
    const codexHome = tempDataDir();
    writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({ models: [codexModel('luna', ['low'])] }));
    expect(createHarnessModels({ HOME: tempDataDir(), CODEX_HOME: codexHome })().codex.models).toEqual([{ name: 'luna', efforts: ['low'] }]);
  });

  it('follow the file as Codex rewrites it, or it goes', () => {
    const home = tempDataDir();
    const models = createHarnessModels({ HOME: home });
    expect(models().codex).toEqual(FIXED);
    const file = writeCodexModels(home, { models: [codexModel('luna', ['low'])] });
    expect(models().codex.models.map((model) => model.name)).toEqual(['luna']);
    writeCodexModels(home, { models: [codexModel('nova', ['low'])] });
    utimesSync(file, new Date(), new Date(Date.now() + 5_000));
    expect(models().codex.models.map((model) => model.name)).toEqual(['nova']);
    rmSync(file);
    expect(models().codex).toEqual(FIXED);
  });

  it('stay as last read while the file is half-written, until it is whole again or goes', () => {
    const home = tempDataDir();
    const models = createHarnessModels({ HOME: home });
    const names = () => models().codex.models.map((model) => model.name);
    const file = writeCodexModels(home, { models: [codexModel('luna', ['low', 'max'])] });
    expect(names()).toEqual(['luna']);
    writeCodexModels(home, '{"models": [{"slug": "no');
    expect(models().codex).toEqual({ models: [{ name: 'luna', efforts: ['low', 'max'] }], efforts: ['low', 'max'] });
    writeCodexModels(home, { models: [codexModel('nova', ['low'])] });
    expect(names()).toEqual(['nova']);
    rmSync(file);
    expect(models().codex).toEqual(FIXED);
    writeCodexModels(home, '{"models": [');
    expect(models().codex).toEqual(FIXED);
  });

  it.each<[string, unknown]>([
    ['not JSON', '{"models": ['],
    ['empty', ''],
    ['null', 'null'],
    ['a list', []],
    ['without models', { fetched_at: 'now' }],
    ['with models that are no list', { models: { luna: {} } }],
    ['with nothing to list', { models: [codexModel('reserve', ['low'], { visibility: 'hide' })] }],
    ['with only entries that are no model', { models: [null, 7, 'luna', [], { visibility: 'list' }, codexModel(9 as never, ['low'])] }],
    ['too big', `${' '.repeat(MAX_CATALOG_BYTES)}${JSON.stringify({ models: [codexModel('luna', ['low'])] })}`],
  ])('are the fixed list when the file is %s', (_, content) => {
    expect(offered(content)).toEqual(FIXED);
  });

  it('are the fixed list, at once, when the file is a folder or a pipe nothing writes to', () => {
    const folder = tempDataDir();
    mkdirSync(join(folder, '.codex', 'models_cache.json'), { recursive: true });
    expect(createHarnessModels({ HOME: folder })().codex).toEqual(FIXED);
    const pipe = tempDataDir();
    mkdirSync(join(pipe, '.codex'));
    execFileSync('mkfifo', [join(pipe, '.codex', 'models_cache.json')]);
    expect(createHarnessModels({ HOME: pipe })().codex).toEqual(FIXED);
  });

  it('leave out a name Codex could read as an option, one too long, and a repeat', () => {
    const names = ['--yolo', 'two words', 'x'.repeat(65), 'luna', 'luna'];
    expect(offered({ models: names.map((name) => codexModel(name, ['low'])) }).models).toEqual([{ name: 'luna', efforts: ['low'] }]);
  });

  it('keep the levels the board knows, lowest first, and the fixed ones for a model that lists none it can read', () => {
    const { models, efforts } = offered({
      models: [
        codexModel('luna', ['max', 'minimal', 'low']),
        codexModel('odd', [], { supported_reasoning_levels: 'high' }),
        codexModel('strange', [], { supported_reasoning_levels: [null, 'low', { effort: 4 }] }),
      ],
    });
    expect(models).toEqual([
      { name: 'luna', efforts: ['low', 'max'] },
      { name: 'odd', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { name: 'strange', efforts: ['low', 'medium', 'high', 'xhigh'] },
    ]);
    expect(efforts).toEqual(['low']);
  });
});
