import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configFolder } from './accounts.ts';
import type { Invocation } from './session.ts';

/**
 * `codex app-server`, as far as listing skills goes: a JSON object a line each way, `initialize` before anything else.
 * It lists the account's own skills, those the account's folder keeps as Codex's own, and the folder's.
 */
export function codexAppServer(env: NodeJS.ProcessEnv): Invocation {
  const home = configFolder('codex', env);
  let ready = false;
  return {
    serve(line) {
      const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params?: { cwds?: string[] } };
      if (id === undefined) return [];
      if (method === 'initialize') {
        ready = true;
        return [{ id, result: { userAgent: 'fake-codex' } }];
      }
      if (!ready) return [{ id, error: { code: -32600, message: 'Not initialized' } }];
      if (method !== 'skills/list') return [{ id, error: { code: -32601, message: `unknown method ${method}` } }];
      const data = (params?.cwds ?? [process.cwd()]).map((cwd) => ({
        cwd,
        skills: [
          ...skillsIn(join(cwd, '.agents', 'skills'), 'repo'),
          ...skillsIn(join(home, 'skills'), 'user'),
          ...skillsIn(join(home, 'skills', '.system'), 'system'),
        ],
        errors: [],
      }));
      return [{ method: 'skills/changed', params: {} }, { id, result: { data } }];
    },
  };
}

function skillsIn(folder: string, scope: string): object[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .map((name) => ({ name, path: join(folder, name, 'SKILL.md') }))
    .filter(({ path }) => existsSync(path))
    .map(({ name, path }) => ({
      name,
      path,
      scope,
      enabled: true,
      pluginId: null,
      description: /^description: (.*)$/m.exec(readFileSync(path, 'utf8'))?.[1] ?? '',
    }));
}
