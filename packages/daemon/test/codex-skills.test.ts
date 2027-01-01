import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCodexSkills, MAX_ANSWER, MAX_LINES, type CodexSkills } from '../src/codex-skills.ts';
import { tempDataDir } from './helpers.ts';

type Times = NonNullable<Parameters<typeof createCodexSkills>[0]>;
const made: CodexSkills[] = [];
/** Ended at once as each test ends, unless it says how long that takes. */
function skillsOfCodex(times: Times = {}): CodexSkills {
  const skills = createCodexSkills({ lastOpen: 0, lastTold: 100, lastMade: 200, ...times });
  made.push(skills);
  return skills;
}
afterEach(async () => {
  await Promise.all(made.splice(0).map((skills) => skills.stop()));
});

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
  let skills: CodexSkills | undefined;
  return {
    /** Asks for the skills; the first call's `times` are the ones that hold. */
    read: (times?: Times, cwd = '/work/shop', env: NodeJS.ProcessEnv = { HOME: folder }) => (skills ??= skillsOfCodex(times)).list({ path, cwd, env }),
    stop: () => skills!.stop(),
    busy: () => skills!.busy(),
    folder,
    said: (file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), 'utf8') : ''),
    alive: () => pids().some(isRunning),
    /** How many were started. */
    started: () => pids().length,
  };
}

const skill = (name: unknown, more: object = {}) => ({ name, description: `Does ${String(name)}.`, scope: 'user', enabled: true, pluginId: null, ...more });
const listing = (skills: object[]) => codex(`if (asked) list(${JSON.stringify(skills)});`).read();

/** Times short enough to wait for. */
const QUICK = { rest: 100, told: 300, made: 600 };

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
    await expect(at.read({ ...QUICK, answer: 1_000 })).rejects.toThrow('took too long');
    if (at.started() > 0) await expect.poll(at.alive, { timeout: 5_000 }).toBe(false);
  });

  it('leaves Codex up for a while after its answer, its input open, so it can finish what it began', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]);`);
    await at.read();
    await wait(300);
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
    await at.read({ rest: 0, told: 5_000, made: 10_000 });
    await wait(50);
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
    await at.read({ rest: 0, told: 5_000, made: 10_000 });
    await wait(50);
    const waiting = expect(at.read()).rejects.toThrow('the board is closing');
    await at.stop();
    await waiting;
    expect([at.started(), at.alive()]).toEqual([1, false]);
    await expect(at.read()).rejects.toThrow('the board is closing');
    expect(at.started()).toBe(1);
  });

  it('leaves none running as the daemon stops, one that will not end too', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
    await at.read();
    await at.stop();
    expect(at.alive()).toBe(false);
  });

  it('fails when there is no Codex there', async () => {
    await expect(skillsOfCodex().list({ path: join(tempDataDir(), 'none'), cwd: '/', env: { HOME: tempDataDir() } })).rejects.toThrow('ENOENT');
  });

  /** Renews its sign-in as it starts, in `ms`, and ends at once when its input closes, as the real one does. */
  const renewing = (ms: number) =>
    `fs.appendFileSync(join('began'), 'x');
     setTimeout(() => fs.appendFileSync(join('saved'), 'x'), ${ms});
     process.stdin.on('end', () => process.exit());`;
  const JOIN = `const join = (name) => require('node:path').join(require('node:path').dirname(pidFile), name);`;

  it('lets a Codex slower to renew its sign-in than to answer keep the new one', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]);`, JOIN + renewing(400));
    await at.read({ rest: 1_000 });
    expect([at.said('began'), at.said('saved')]).toEqual(['x', '']);
    expect(at.busy()).toBe(true);
    await expect.poll(at.busy, { timeout: 5_000 }).toBe(false);
    expect(at.alive()).toBe(false);
    expect(at.said('saved')).toBe('x');
  });

  it.each([
    ['never answers', ''],
    ['prints without end', `if (asked) process.stdout.write('x'.repeat(${MAX_ANSWER + 1}));`],
    ['refuses the question', `if (asked) say({ id, error: { message: 'no' } });`],
  ])('lets one that %s keep it too, though the question has failed', async (_, body) => {
    const at = codex(body, JOIN + renewing(600));
    await expect(at.read({ answer: 300, rest: 2_000 })).rejects.toThrow("didn't list");
    // On a busy machine the question can run out of time before the stand-in is up.
    await expect.poll(at.alive, { timeout: 1_500 }).toBe(true);
    expect(at.said('saved')).toBe('');
    await expect.poll(at.alive, { timeout: 5_000 }).toBe(false);
    expect(at.said('saved')).toBe('x');
  });

  it('is not kept up by questions a stuck one never answers', async () => {
    const at = codex('', `process.stdin.on('end', () => process.exit());`);
    const times = { answer: 300, rest: 1_500, told: 100, made: 200 };
    for (let asked = 0; asked < 3; asked += 1) await expect(at.read(times)).rejects.toThrow("didn't list");
    expect(at.started()).toBe(1);
    // Under a second of its rest is left; one that started again at the last question would have all of it, and more.
    expect(at.alive()).toBe(true);
    await wait(1_300);
    expect(at.alive()).toBe(false);
  });

  it('answers after a slow question, on the same Codex', async () => {
    const at = codex(`if (asked) { global.count = (global.count ?? 0) + 1; if (global.count > 1) list([{ name: 'ok' }]); }`);
    await expect(at.read({ answer: 300 })).rejects.toThrow('took too long');
    expect(await at.read()).toHaveLength(1);
    expect(at.started()).toBe(1);
  });

  it('gives up on a question whose turn never comes, as the last Codex will not end', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`);
    await at.read({ answer: 1_000, rest: 0, told: 5_000, made: 10_000 });
    await wait(50);
    await expect(at.read()).rejects.toThrow('still closing');
    expect(at.started()).toBe(1);
  });

  it('starts one for an account however many ask, by whichever name of its folder, and one for each other', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]);`);
    mkdirSync(join(at.folder, '.codex'));
    symlinkSync(join(at.folder, '.codex'), join(at.folder, 'link'));
    const named = [undefined, join(at.folder, '.codex'), `${at.folder}/.codex/`, join(at.folder, 'link')];
    const homes = named.map((CODEX_HOME) => ({ HOME: at.folder, CODEX_HOME }));
    await Promise.all(Array.from({ length: 30 }, (_, n) => at.read(undefined, `/work/${n}`, homes[n % 4])));
    expect(at.started()).toBe(1);
    await at.read(undefined, '/work', { HOME: at.folder, CODEX_HOME: join(at.folder, 'other') });
    expect(at.started()).toBe(2);
  });

  it('gives a sign-in being renewed as the daemon stops a moment to be saved', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]);`, JOIN + renewing(500));
    await at.read({ lastOpen: 1_500 });
    await at.stop();
    expect([at.said('saved'), at.alive()]).toEqual(['x', false]);
  });

  it.each([
    ['is still to answer', 5_000],
    ['has let a question run out of time', 200],
  ])('gives that moment to one that %s, however long it has been up', async (_, answer) => {
    const at = codex('', JOIN + renewing(1_200));
    const asked = expect(at.read({ answer, renews: 100, lastOpen: 2_500 })).rejects.toThrow("didn't list");
    await expect.poll(() => at.said('began'), { timeout: 5_000 }).toBe('x');
    await wait(400);
    expect(at.said('saved')).toBe('');
    await at.stop();
    await asked;
    expect(at.said('saved')).toBe('x');
  });

  it("does not cost one folder its list for another's being too long", async () => {
    const at = codex(`if (asked) list([{ name: 'ok', description: params.cwds[0] === '/big' ? 'x'.repeat(${MAX_ANSWER + 1}) : '' }]);`);
    await expect(at.read(undefined, '/big')).rejects.toThrow('too long');
    expect(await at.read(undefined, '/good')).toHaveLength(1);
    const both = [expect(at.read(undefined, '/good')).resolves.toHaveLength(1), at.read(undefined, '/big').catch(() => {})];
    await both[0];
    expect(at.started()).toBe(1);
    await at.stop();
    await both[1];
  });

  it.each([
    ['one long line', 'x'],
    ['empty lines', '\\n'],
  ])('reads no more of one that prints %s without end', async (_, what) => {
    const at = codex(`if (asked) { const more = () => process.stdout.write('${what}'.repeat(1 << 20), more); more(); }`);
    await expect(at.read({ rest: 1_000, answer: 10_000, told: 300, made: 600 })).rejects.toThrow('too long');
    await expect.poll(() => at.read().catch((error: Error) => error.message), { timeout: 10_000 }).toContain('without end');
    await expect.poll(at.alive, { timeout: 5_000 }).toBe(false);
  });

  it('rests from its last answer, though a question before it ran out of time', async () => {
    const at = codex(`if (asked) { global.count = (global.count ?? 0) + 1; if (global.count > 1) list([{ name: 'ok' }]); }`);
    await expect(at.read({ answer: 300, rest: 1_500 })).rejects.toThrow('took too long');
    await wait(1_000);
    expect(await at.read()).toHaveLength(1);
    await wait(1_000);
    expect(at.alive()).toBe(true);
  });

  it('does not wait long for what Codex leaves behind', async () => {
    const at = codex(`if (asked) {
      const child = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'inherit', 'ignore'] });
      fs.appendFileSync(pidFile, child.pid + '\\n');
      list([{ name: 'ok' }]);
      process.stdin.on('end', () => process.exit());
    }`);
    await at.read({ rest: 500, told: 500, made: 20_000 });
    await expect.poll(at.busy, { timeout: 6_000 }).toBe(false);
    expect(at.alive()).toBe(false);
  });

  it('ends at once as the daemon stops, one up too long to be renewing still', async () => {
    const at = codex(`if (asked) list([{ name: 'ok' }]);`, `process.stdin.on('end', () => process.exit());`);
    await at.read({ lastOpen: 4_000, renews: 100 });
    await wait(150);
    const began = Date.now();
    await at.stop();
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(at.alive()).toBe(false);
  });

  it('passes over lines that are not its answer', async () => {
    const at = codex(`if (asked) { process.stdout.write('not json\\n'); say({ id, method: 'ask/user' }); say({ method: 'skills/changed' }); list([{ name: 'ok' }]); }`);
    expect(await at.read()).toHaveLength(1);
  });
});
