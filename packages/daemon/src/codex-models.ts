// The models the board offers for each harness. Codex's come from the list it keeps for its own model picker
// (`~/.codex/models_cache.json`), so they change with Codex. That file is another program's: one that is missing,
// broken, huge or not shaped as expected gives the fixed list, and never an error. One that stops being JSON, as while
// it is being written, leaves the list as last read.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isObject } from './json.ts';
import { CODEX_EFFORTS, EFFORTS, FIXED_MODELS, MODEL_NAME, type HarnessModel, type HarnessModelList, type HarnessModels } from './protocol.ts';

/** The largest list read: Codex's is about 200 KB. */
export const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
/** The most models offered, and the longest name of one. */
const MAX_MODELS = 50;
const MAX_MODEL_NAME = 64;

/** Reads the models offered now, from the Codex home `env` gives. The file is read again only once it has changed. */
export function createHarnessModels(env: NodeJS.ProcessEnv): () => HarnessModels {
  let last: { stamp: string; models: HarnessModels } | undefined;
  return () => {
    let fd: number | undefined;
    try {
      // Non-blocking, so a pipe in its place can't hold the daemon up.
      fd = openSync(join(env.CODEX_HOME || join(env.HOME || homedir(), '.codex'), 'models_cache.json'), constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_CATALOG_BYTES) return FIXED_MODELS;
      const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
      if (last?.stamp !== stamp) last = { stamp, models: withCodex(readFileSync(fd, 'utf8'), last?.models ?? FIXED_MODELS) };
      return last.models;
    } catch {
      last = undefined;
      return FIXED_MODELS;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  };
}

/** The models with Codex's as `text` lists them; `before` when it isn't JSON, as a file half-written isn't. */
function withCodex(text: string, before: HarnessModels): HarnessModels {
  let catalog: unknown;
  try {
    catalog = JSON.parse(text);
  } catch {
    return before;
  }
  const codex = codexList(catalog);
  return codex === undefined ? FIXED_MODELS : { ...FIXED_MODELS, codex };
}

/** The models Codex marks to list, in its picker's order; undefined when there are none to read. */
function codexList(catalog: unknown): HarnessModelList | undefined {
  if (!isObject(catalog) || !Array.isArray(catalog.models)) return undefined;
  const listed = catalog.models.filter(isObject).filter((model) => model.visibility === 'list' && isModelName(model.slug));
  const place = (model: Record<string, unknown>) => (typeof model.priority === 'number' ? model.priority : Number.MAX_VALUE);
  const byName = new Map<string, HarnessModel>();
  for (const model of listed.sort((a, b) => place(a) - place(b))) {
    const name = model.slug as string;
    if (byName.size < MAX_MODELS && !byName.has(name)) byName.set(name, { name, efforts: levelsOf(model.supported_reasoning_levels) });
  }
  if (byName.size === 0) return undefined;
  const models = [...byName.values()];
  return { models, efforts: EFFORTS.filter((effort) => models.every((model) => model.efforts.includes(effort))) };
}

const isModelName = (slug: unknown): slug is string => typeof slug === 'string' && slug.length <= MAX_MODEL_NAME && MODEL_NAME.test(slug);

/** The levels a model lists that the board knows, lowest first; the fixed ones when it lists none of them. */
function levelsOf(levels: unknown): HarnessModel['efforts'] {
  const named = Array.isArray(levels) ? levels.filter(isObject).map((level) => level.effort) : [];
  const known = EFFORTS.filter((effort) => named.includes(effort));
  return known.length === 0 ? CODEX_EFFORTS : known;
}
