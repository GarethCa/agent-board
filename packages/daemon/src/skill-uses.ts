// How many times each skill or command was sent from the board (`agent.skillUses`, `agent.skillUsed`), for the list a /
// opens to put the most used first. It keeps the name and a count, never the message.
import type { DatabaseSync } from 'node:sqlite';
import { isSkillName } from './claude-skills.ts';
import { invalidParams, paramsObject } from './params.ts';
import type { DaemonMethods, SkillUses } from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';

export function skillUseHandlers<Context>(db: DatabaseSync): RpcHandlers<Pick<DaemonMethods, 'agent.skillUses' | 'agent.skillUsed'>, Context> {
  const add = db.prepare('INSERT INTO skill_uses (name, count) VALUES (?, 1) ON CONFLICT (name) DO UPDATE SET count = count + 1');
  const all = db.prepare('SELECT name, count FROM skill_uses ORDER BY count DESC, name');
  return {
    'agent.skillUses': () => all.all().map(({ name, count }) => ({ name, count }) as SkillUses),
    'agent.skillUsed': (params) => {
      const { name } = paramsObject(params);
      if (!isSkillName(name)) throw invalidParams('name must be the name of a skill or command');
      add.run(name);
      return null;
    },
  };
}
