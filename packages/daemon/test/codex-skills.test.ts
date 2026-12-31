import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { codexSkills, MAX_ANSWER, MAX_LINES, stopCodexSkills, type CodexSkillsOptions } from '../src/codex-skills.ts';
import { tempDataDir } from './helpers.ts';

/** A script in Codex's place (the fake Codex only answers well) that runs `body` for each line it is told, with `say` to answer and `list` to answer the list asked for. */
function codex(body: string, first = '') {
  const folder = tempDataDir();
  const path = join(folder, 'app-server-stand-in');
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('node:fs');
const say = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
let id;
const list = (skills) => say({ id, result: { data: [{ cwd: '/', skills, errors: [] }] } });
const pidFile = ${JSON.stringify(join(folder, 'pid'))};
fs.appendFileSync(pidFile, process.pid + '\\n');
${first}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const told = JSON.parse(line);
  const { method, params } = told;
  id = told.id;
  const asked = method === 'skills/list';
  if (method === 'initialize' && !global.slow) say({ id, result: {} });
  ${body}
});
`,
  );
  chmodSync(path, 0o755);
  const pids = () => (existsSync(join(folder, 'pid')) ? readFileSync(join(folder, 'pid'), 'utf8').trim().split('\n').map(Number) : []);
  const isAlive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  return {
    read: (times?: CodexSkillsOptions['times'], cwd = '/work/shop') => codexSkills({ path, cwd, env: { HOME: folder }, times }),
    alive: () => pids().some(isAlive),
    /** How many were started. */
    started: () => pids().length,
  };
}

const skill = (name: unknown, more: object = {}) => ({ name, description: `Does ${String(name)}.`, scope: 'user', enabled: true, pluginId: null, ...more });
const listing = (skills: object[]) => codex(`if (asked) list(${JSON.stringify(skills)});`).read();

afterEach(stopCodexSkills);

/** Times short enough to wait for. */
const QUICK = { rest: 100, end: 300 };

describe('codexSkills', () => {
  it('shakes hands, asks for the one folder, and ends Codex once it has rested', async () => {
    const at = codex(`global.told = [...(global.told ?? []), method];
      if (asked) list([{ name: global.told.join('_').replace('/', '-'), description: params.cwds.join() }]);`);
    expect(await at.read(QUICK)).toEqual([{ name: 'initialize_initialized_skills-list', description: '/work/shop', expects: null, from: 'built-in' }]);
    await expect.poll(at.alive).toBe(false);
  });

  it('says whose each is, keeps two of one name, and leaves out one that is off', async () => {
    const found = await listing([
      skill('tidy'),
      skill('tidy', { scope: 'repo' }),
      skill('docs:write', { pluginId: 'docs@shop' }),
      skill('plan', { scope: 'system' }),
      skill('company', { scope: 'admin' }),
      skill('off', { enabled: false }),
    ]);
    expect(found.map(({ name, from }) => `${name} ${from}`)).toEqual(['company built-in', 'docs:write plugin', 'plan built-in', 'tidy yours', 'tidy project']);
  });

  it('takes what a skill says to people first, cut to one plain line', async () => {
    const found = await listing([
      skill('a', { interface: { shortDescription: 'For\npeople\u202e' }, shortDescription: 'no' }),
      skill('b', { interface: null, shortDescription: 'Short' }),
      skill('c', { description: 'x'.repeat(5000) }),
      skill('d', { description: { not: 'text' } }),
    ]);
    expect(found.map((each) => each.description?.slice(0, 20) ?? null)).toEqual(['For people', 'Short', 'x'.repeat(20), null]);
    expect(found[2]!.description).toHaveLength(1024);
  });

  it('leaves out what could not be typed as a name', async () => {
    expect(await listing([skill('two words'), skill('a\nb'), skill(7), skill('-x'), skill('x'.repeat(200)), skill('ok')])).toHaveLength(1);
  });

  it.each([
    ['gives an error', `if (asked) say({ id, error: { message: 'no\\nsuch method' } });`, 'no such method'],
    ['answers in another shape', `if (asked) say({ id, result: { skills: [] } });`, 'could not be read'],
    ['ends without an answer', `process.exit(3);`, 'ended first'],
    ['prints line after line', `if (asked) process.stdout.write('\\n'.repeat(${MAX_LINES + 1}));`, 'too long'],
    ['prints without end', `if (asked) process.stdout.write('x'.repeat(${MAX_ANSWER + 1}));`, 'too long'],
  ])('fails when Codex %s', async (_, body, why) => {
    const at = codex(body);
    await expect(at.read(QUICK)).rejects.toThrow(why);
    await expect.poll(at.alive).toBe(false);
  });

  it('stops a Codex that never answers, one that ignores being told to end too', async () => {
    const at = codex(`process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
    await expect(at.read({ ...QUICK, answer: 1_000 })).rejects.toThrow('too long');
    if (at.started() > 0) await expect.poll(at.alive, { timeout: 5_000 }).toBe(false);
  });

  it('leaves Codex up for a while after its answer, its input open, so it can finish what it began', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]);`);
    await at.read();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(at.alive()).toBe(true);
  });

  it('asks one Codex about every folder, each once at a time and read afresh', async () => {
    const at = codex(`if (asked) { global.count = (global.count ?? 0) + 1; list([{ name: 'n' + global.count, description: params.cwds[0] + ' ' + params.forceReload }]); }`);
    const found = await Promise.all(['/a', '/b', '/a', '/c'].map((cwd) => at.read(undefined, cwd)));
    expect(found.map(([only]) => `${only!.name} ${only!.description}`)).toEqual(['n1 /a true', 'n2 /b true', 'n1 /a true', 'n3 /c true']);
    expect((await at.read())[0]!.name).toBe('n4');
    expect(at.started()).toBe(1);
  });

  it('asks nothing until Codex has answered its first word', async () => {
    const at = codex(`if (method === 'initialize') { global.busy = true; setTimeout(() => { global.busy = false; say({ id: 1, result: {} }); }, 200); }
      else if (global.busy) say({ id, error: { message: 'Not initialized' } });
      else if (asked) list([{ name: 'ok' }]);`, 'global.slow = true;');
    expect(await at.read()).toHaveLength(1);
  });

  it('fails when Codex refuses its first word', async () => {
    const at = codex(`if (method === 'initialize') say({ id, error: { message: 'too old' } });`, 'global.slow = true;');
    await expect(at.read(QUICK)).rejects.toThrow('too old');
  });

  it.each([
    ['still runs', 'setInterval(() => {}, 1000);'],
    ['has ended', 'setTimeout(() => process.exit(), 50);'],
  ])('leaves nothing running that a script round Codex started, when the script %s', async (_, then) => {
    const at = codex(`if (asked) {
      const child = require('node:child_process').spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
      fs.appendFileSync(pidFile, child.pid + '\\n');
      list([{ name: 'ok' }]);
      ${then}
    }`);
    await at.read(QUICK);
    expect(at.started()).toBe(2);
    await expect.poll(at.alive, { timeout: 5_000 }).toBe(false);
  });

  it('starts another only once the last one is gone', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]); process.stdin.on('end', () => setTimeout(() => process.exit(), 200)); setInterval(() => {}, 1000);`);
    await at.read({ rest: 0, end: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const next = at.read();
    expect(at.started()).toBe(1);
    expect(await next).toHaveLength(1);
    expect(at.started()).toBe(2);
  });

  it('is done with a Codex that ends with its output still held open', async () => {
    const at = codex(`if (asked) { require('node:child_process').spawn('/bin/sleep', ['5'], { stdio: ['ignore', 'inherit', 'ignore'] }).unref(); setTimeout(() => process.exit(), 50); }`);
    const began = Date.now();
    await expect(at.read()).rejects.toThrow('ended first');
    expect(Date.now() - began).toBeLessThan(4_500);
  });

  it('starts none for a question that was waiting as the daemon stopped', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
    await at.read({ rest: 0, end: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const waiting = expect(at.read()).rejects.toThrow('the board is closing');
    await stopCodexSkills();
    await waiting;
    expect([at.started(), at.alive()]).toEqual([1, false]);
    // Stopped, not shut for good.
    expect(await at.read()).toHaveLength(1);
  });

  it('leaves none running as the daemon stops, one that will not end too', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
    await at.read();
    await stopCodexSkills();
    expect(at.alive()).toBe(false);
  });

  it('fails when there is no Codex there', async () => {
    await expect(codexSkills({ path: join(tempDataDir(), 'none'), cwd: '/', env: {} })).rejects.toThrow('ENOENT');
  });

  it('passes over lines that are not its answer', async () => {
    const at = codex(`if (asked) { process.stdout.write('not json\\n'); say({ id, method: 'ask/user' }); say({ method: 'skills/changed' }); list([{ name: 'ok' }]); }`);
    expect(await at.read()).toHaveLength(1);
  });
});
