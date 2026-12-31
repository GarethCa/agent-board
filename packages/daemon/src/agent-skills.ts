// What an agent can be sent by name, whichever harness it is on: one that runs (`agent.skills`), and one about to be
// started (`agent.skillsAt`). Claude's are read from files (`claude-skills.ts`), Codex's are asked for (`codex-skills.ts`).
import { join } from 'node:path';
import { accountEnv, type Accounts } from './accounts.ts';
import { claudeSkills } from './claude-skills.ts';
import type { CodexSkills } from './codex-skills.ts';
import type { HarnessPaths } from './harness-path.ts';
import { quietEnv } from './intake-quick-agent.ts';
import { absolutePathParam, invalidParams, oneOf, paramsObject, stringParam } from './params.ts';
import { HARNESSES, type Agent, type AgentSkill, type DaemonMethods, type Harness, type Zone } from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

export interface AgentSkillsOptions {
  agent(sessionId: string): Pick<Agent, 'harness' | 'cwd' | 'account'> | undefined;
  zone(id: string): Zone | undefined;
  accounts: Pick<Accounts, 'stored'>;
  harnessPaths: Pick<HarnessPaths, 'path' | 'refresh' | 'launchEnv' | 'notFound'>;
  codexSkills: Pick<CodexSkills, 'list'>;
  env: NodeJS.ProcessEnv;
  /** A folder of the board's own, which no project is in. */
  noProject: string;
}

export function agentSkillHandlers<Context>(options: AgentSkillsOptions): RpcHandlers<Pick<DaemonMethods, 'agent.skills' | 'agent.skillsAt'>, Context> {
  const { harnessPaths } = options;
  const list = async (harness: Harness, cwd: string, account: string): Promise<AgentSkill[]> => {
    const stored = options.accounts.stored(account);
    const env = { ...options.env, ...(stored === undefined ? {} : accountEnv(stored)) };
    if (harness === 'claude') return claudeSkills(cwd, env);
    const path = harnessPaths.path('codex') ?? (await harnessPaths.refresh('codex'));
    if (path === undefined) throw new Error(harnessPaths.notFound('codex'));
    return options.codexSkills.list({ path, cwd, env: quietEnv(harnessPaths.launchEnv(env)) });
  };
  return {
    'agent.skills': (params) => {
      const sessionId = stringParam(paramsObject(params), 'sessionId');
      const agent = options.agent(sessionId);
      if (agent === undefined) throw invalidParams(`Unknown agent: ${sessionId}`);
      return list(agent.harness, agent.cwd, agent.account);
    },
    'agent.skillsAt': (params) => {
      const fields = paramsObject(params);
      const harness = oneOf(fields, 'harness', HARNESSES);
      const zone = fields.zoneId === null ? undefined : options.zone(stringParam(fields, 'zoneId'));
      if (zone === undefined && fields.zoneId !== null) throw invalidParams(`Unknown zone: ${String(fields.zoneId)}`);
      const account = zone === undefined ? harness : harness === 'claude' ? zone.claudeAccount : zone.codexAccount;
      return list(harness, placeOf(fields.repo, zone) ?? options.noProject, account);
    },
  };
}

/** The folder a new agent would work in, as its start picks it; undefined for one with no project to have skills of its own. */
function placeOf(repo: unknown, zone: Zone | undefined): string | undefined {
  if (repo !== undefined) {
    const picked = paramsObject(repo);
    return 'scratch' in picked ? undefined : absolutePathParam(picked, 'path');
  }
  if (zone === undefined) return undefined;
  return zone.repoRoot !== null ? join(zone.repoRoot, zone.folder) : (zone.defaultRepo ?? zone.groupFolder ?? undefined);
}
