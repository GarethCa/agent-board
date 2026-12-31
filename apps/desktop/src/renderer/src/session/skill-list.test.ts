import { describe, expect, test } from 'vitest';
import type { AgentSkill } from '@agent-board/daemon/protocol';
import { carriedName, changedList, findSkills, firstSelected, FRESH, ledBy, mayLead, openedWith, pickedText, skillEntries, skillKey, skillLength, sourceWords, staysShut, takesNameOff, terminalEntries, typedName, type KeptWords, type SkillEntry } from './skill-list';

const skill = (name: string, more: Partial<AgentSkill> = {}): AgentSkill => ({ name, description: null, expects: null, from: 'project', ...more });
const entry = (name: string, more: Partial<SkillEntry> = {}): SkillEntry => ({ sign: '/', name, description: null, expects: null, source: 'project', hidesProject: false, ...more });
const names = (entries: SkillEntry[], typed: string) => findSkills(entries, typed).map((row) => row.entry.name);
const key = (name: string, more: object = {}) => ({ key: name, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, isComposing: false, ...more });

describe('what is in the list', () => {
  test('the skills read, then those that come with Claude Code', () => {
    const all = skillEntries([skill('deploy', { from: 'yours', hidesProject: true })], 'claude');
    expect(all[0]).toEqual(entry('deploy', { source: 'yours', hidesProject: true }));
    expect(all.map((each) => each.name)).toEqual(expect.arrayContaining(['code-review', 'compact']));
  });

  test('one read stands in for a built-in of its name', () => {
    expect(skillEntries([skill('simplify')], 'claude').filter((each) => each.name === 'simplify')).toEqual([entry('simplify')]);
  });

  test("a Codex agent's are only those read, each with a $ before it", () => {
    expect(skillEntries([skill('deploy'), skill('deploy', { from: 'yours' })], 'codex')).toEqual([entry('deploy', { sign: '$' }), entry('deploy', { sign: '$', source: 'yours' })]);
  });

  test('an agent about to be started has no conversation to clear or sum up', () => {
    const fresh = skillEntries([], 'claude', true).map((each) => each.name);
    expect(fresh).toContain('plan');
    expect(fresh).not.toContain('clear');
    expect(fresh).not.toContain('compact');
  });

  test("a plugin's skill says which plugin it is from", () => {
    expect(sourceWords(entry('release:notes', { source: 'plugin' }))).toBe('release');
    expect(sourceWords(entry('notes', { source: 'yours' }))).toBe('Yours');
  });
});

describe('what typing finds', () => {
  test('with only a /, every one by its own name, without its plugin', () => {
    expect(names([entry('zebra'), entry('zoo:apple'), entry('Mango'), entry('a:mango')], '')).toEqual(['zoo:apple', 'a:mango', 'Mango', 'zebra']);
  });

  test('with only a /, up to five of the most used come first, and are not repeated below', () => {
    const all = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => entry(name));
    const uses = new Map([['g', 9], ['f', 2], ['c', 2], ['b', 1], ['d', 1], ['e', 1], ['gone', 50]]);
    const rows = findSkills(all, '', uses);
    expect(rows.map((row) => `${row.group}: ${row.entry.name}`)).toEqual(['Most used: g', 'Most used: c', 'Most used: f', 'Most used: b', 'Most used: d', 'A to Z: a', 'A to Z: e']);
    expect(findSkills(all, '').every((row) => row.group === 'A to Z')).toBe(true);
  });

  test('of two that fit as well, the more used is first; a better fit still beats it', () => {
    const uses = new Map([['deploy-b', 3], ['re-deploy', 40]]);
    expect(findSkills([entry('deploy-a'), entry('deploy-b'), entry('re-deploy')], 'dep', uses).map((row) => row.entry.name)).toEqual(['deploy-b', 'deploy-a', 're-deploy']);
  });

  test('commands that open in Terminal wait for letters, then come last under their own heading', () => {
    const all = [entry('my-config'), ...terminalEntries('claude', [])];
    expect(names(all, '')).toEqual(['my-config']);
    expect(findSkills(all, 'config').map((row) => [row.entry.name, row.group])).toEqual([['my-config', undefined], ['config', 'Opens in Terminal']]);
    // "settings" is only in what /config does.
    expect(names(all, 'settings')).toEqual([]);
  });

  test('a Terminal command found by name hides no skill found by its description', () => {
    const all = [entry('rewrite', { description: 'Rewrites a module' }), ...terminalEntries('claude', [])];
    expect(names(all, 'mod')).toEqual(['rewrite', 'model']);
  });

  test('a skill of the same name and sign stands in for a Terminal command', () => {
    expect(terminalEntries('claude', [entry('usage')]).map((each) => each.name)).not.toContain('usage');
    expect(terminalEntries('codex', [entry('review', { sign: '$' })]).map((each) => each.name)).toContain('review');
  });

  test('the closest first: the whole name, its start, its plugin, a word in it, letters in it, its description', () => {
    const all = [
      entry('ship', { description: 'Runs the tests' }),
      entry('latest'),
      entry('run-tests'),
      entry('test:all'),
      entry('testing'),
      entry('qa:test'),
    ];
    expect(names(all, 'test')).toEqual(['qa:test', 'testing', 'test:all', 'run-tests', 'latest', 'ship']);
  });

  test('case makes no difference, and the letters found are marked', () => {
    expect(findSkills([entry('release:Notes')], 'NO')).toEqual([{ entry: entry('release:Notes'), mark: { start: 8, end: 10 } }]);
  });

  test('one letter finds only the start of a word', () => {
    expect(names([entry('map'), entry('tidy-attic'), entry('apple')], 'a')).toEqual(['apple', 'tidy-attic']);
  });

  test('three letters find a description only when no name has them', () => {
    const all = [entry('ship', { description: 'Deploys the shop' }), entry('depot')];
    expect(names(all, 'dep')).toEqual(['depot']);
    expect(names(all, 'depl')).toEqual(['ship']);
    expect(names(all, 'sho')).toEqual(['ship']);
    expect(names(all, 'th')).toEqual([]);
  });

  test('letters a pattern would read specially are only letters', () => {
    expect(names([entry('a.b'), entry('axb')], 'a.b')).toEqual(['a.b']);
  });
});

describe('when it is open', () => {
  test('for a / that starts the box and a name after it', () => {
    expect(typedName('/')).toBe('');
    expect(typedName('/release:no')).toBe('release:no');
    expect(typedName('/été')).toBe('été');
  });

  test.each(['', 'and/or', ' /deploy', '/deploy now', '/Users/ada', '/deploy\n'])('not for %j', (text) => {
    expect(typedName(text)).toBeUndefined();
  });

  test('once shut it stays shut until a / starts the box anew', () => {
    expect(staysShut(true, '/de', '/dep', false)).toBe(true);
    expect(staysShut(true, '/d', '/', false)).toBe(false);
    expect(staysShut(true, '/d', '', false)).toBe(false);
    expect(staysShut(true, 'deploy', '/deploy', false)).toBe(false);
  });

  test('a paste keeps it shut', () => {
    expect(staysShut(false, '', '/tmp', true)).toBe(true);
  });
});

describe('opened from + with words in the box', () => {
  const kept: KeptWords = { text: 'fix the login ', caret: [3, 3], details: 'fix the login ' };

  test('a / goes before the words, which wait as the details', () => {
    expect(openedWith(kept)).toEqual({ text: '/ fix the login ', caret: 1 });
    expect(typedName('/ fix the login ', kept)).toBe('');
    expect(typedName('/dep fix the login ', kept)).toBe('dep');
    expect(pickedText({ sign: '/', name: 'deploy' }, kept)).toBe('/deploy fix the login ');
  });

  test('changing the words themselves ends it', () => {
    expect(typedName('/dep fix the logout ', kept)).toBeUndefined();
  });

  test('an empty box holds only the /', () => {
    const empty: KeptWords = { text: '', caret: [0, 0], details: '' };
    expect(openedWith(empty).text).toBe('/');
    expect(pickedText({ sign: '/', name: 'deploy' }, empty)).toBe('/deploy ');
  });
});

describe('a name in the box', () => {
  const all = [entry('deploy'), entry('compact', { source: 'command' })];

  test('is known once typed in full, alone or with details', () => {
    expect(ledBy('/deploy', all)?.name).toBe('deploy');
    expect(ledBy('/deploy\nnow', all)?.name).toBe('deploy');
    expect(ledBy('/deployed', all)).toBeUndefined();
    expect(ledBy('/deploy/now', all)).toBeUndefined();
  });

  test('is known by the sign its harness runs it with', () => {
    const codex = [entry('deploy', { sign: '$' })];
    expect(ledBy('$deploy now', codex)?.name).toBe('deploy');
    expect(ledBy('/deploy now', codex)).toBeUndefined();
    expect(skillLength('$deploy now', codex)).toBe(7);
    expect(pickedText(codex[0]!)).toBe('$deploy ');
    expect([mayLead('$deploy', 'codex'), mayLead('/deploy', 'claude'), mayLead('$deploy', 'claude'), mayLead('$ deploy', 'codex')]).toEqual([true, true, false, false]);
  });

  test('is known with the other sign too: the last one there, or one listed with details after it', () => {
    const codex = [entry('deploy', { sign: '$' })];
    expect(carriedName('/deploy', 'deploy')).toBe('deploy');
    expect(carriedName('/deploy now', undefined, codex)).toBe('deploy');
    // It may be the start of a longer one.
    expect(carriedName('/deploy', undefined, codex)).toBeUndefined();
    expect(carriedName('/tmp is full', undefined, codex)).toBeUndefined();
    expect(carriedName('/deployed', 'deploy', codex)).toBeUndefined();
  });

  test('is marked in a sent message when it is a skill, not a command of the session', () => {
    expect(skillLength('/deploy now', all)).toBe(7);
    expect(skillLength('/compact', all)).toBe(0);
    expect(skillLength('/std', all)).toBe(0);
  });

  test('goes whole at Backspace, with nothing typed after it', () => {
    const off = (text: string, at: number, more: object = {}) => takesNameOff(key('Backspace', more), text, [at, at], 'deploy');
    expect(off('/deploy ', 8)).toBe(true);
    expect(off('/deploy', 7)).toBe(true);
    expect(off('/deploy', 4)).toBe(false);
    expect(off('/deploy now', 8)).toBe(false);
    expect(off('/deploy ', 8, { altKey: true })).toBe(false);
    expect(takesNameOff(key('Backspace'), '/deploy ', [0, 8], 'deploy')).toBe(false);
    // One typed by hand goes a letter at a time.
    expect(takesNameOff(key('Backspace'), '/deploy ', [8, 8], undefined)).toBe(false);
    expect(takesNameOff(key('Backspace'), '$deploy ', [8, 8], 'deploy')).toBe(true);
  });
});

describe('what a change to the box leaves of its list', () => {
  const picked = { shut: true, picked: 'deploy' };

  test('a picked name is known as one while the box starts with it', () => {
    expect(changedList(picked, '/deploy ', '/deploy now', false)).toEqual(picked);
    expect(changedList(picked, '/deploy ', '/deplo', false)).toEqual({ shut: true });
    expect(changedList(picked, '$deploy ', '$deploy now', false)).toMatchObject({ picked: 'deploy' });
    expect(changedList(picked, '/deploy ', '', false)).toBe(FRESH);
  });

  test('kept words wait while a name is typed before them, and are its own once changed', () => {
    const list = { shut: false, kept: { text: 'x', caret: [1, 1] as [number, number], details: 'x' } };
    expect(changedList(list, '/ x', '/dep x', false)).toBe(list);
    expect(changedList(list, '/ x', '/ xy', false)).toEqual({ shut: true });
  });
});

describe('its keys', () => {
  const list = { rows: findSkills([entry('deploy'), entry('deploy-docs')], 'deploy'), selected: 0, typed: 'deploy', sends: true };

  test('the arrows move, Tab picks and Esc closes', () => {
    expect(['ArrowUp', 'ArrowDown', 'Tab', 'Escape', 'x'].map((each) => skillKey(key(each), list))).toEqual(['up', 'down', 'pick', 'close', undefined]);
  });

  test('Enter picks, but sends a name typed in full', () => {
    expect(skillKey(key('Enter'), { ...list, selected: 1 })).toBe('pick');
    expect(skillKey(key('Enter'), list)).toBeUndefined();
  });

  test('Enter picks a command that opens in Terminal, though its name is typed in full', () => {
    expect(skillKey(key('Enter'), { rows: findSkills(terminalEntries('claude', []), 'config'), selected: 0, typed: 'config', sends: true })).toBe('pick');
  });

  test("a Terminal command typed in full is the one selected, though a skill is found before it", () => {
    const rows = findSkills([entry('code-review', { sign: '$' }), ...terminalEntries('codex', [])], 'review');
    expect(rows.map((row) => row.entry.name)).toEqual(['code-review', 'review']);
    expect([firstSelected(rows, 'review'), firstSelected(rows, 'revie')]).toEqual([1, 0]);
    expect(skillKey(key('Enter'), { rows, selected: 1, typed: 'review', sends: true })).toBe('pick');
    // One moved to is the one picked.
    expect(skillKey(key('Enter'), { rows, selected: 0, typed: 'review', sends: true })).toBe('pick');
  });

  test('Enter picks a name typed in full where it would not send, or where picking gives it its sign', () => {
    expect(skillKey(key('Enter'), { ...list, sends: false })).toBe('pick');
    expect(skillKey(key('Enter'), { ...list, rows: findSkills([entry('deploy', { sign: '$' })], 'deploy') })).toBe('pick');
  });

  test("Enter sends Codex's own commands, whatever skill they find, but for one moved to", () => {
    const review = { rows: findSkills([entry('code-review', { sign: '$' }), entry('review-docs', { sign: '$' })], 'review'), selected: 0, typed: 'review', sends: true };
    expect(review.rows).toHaveLength(2);
    expect(skillKey(key('Enter'), review)).toBeUndefined();
    expect(skillKey(key('Tab'), review)).toBe('pick');
    expect(skillKey(key('Enter'), { ...review, selected: 1 })).toBe('pick');
    expect(skillKey(key('Enter'), { ...review, sends: false })).toBe('pick');
    expect(skillKey(key('Enter'), { ...review, rows: findSkills([entry('code-review')], 'review') })).toBe('pick');
  });

  test('Enter picks a name typed in other letters: Claude would not know it', () => {
    expect(skillKey(key('Enter'), { rows: findSkills([entry('deploy')], 'DEPLOY'), selected: 0, typed: 'DEPLOY', sends: true })).toBe('pick');
  });

  test('with nothing found only Esc is its own', () => {
    expect(['Enter', 'Tab', 'ArrowDown', 'Escape'].map((each) => skillKey(key(each), { rows: [], selected: 0, typed: 'x', sends: true }))).toEqual([undefined, undefined, undefined, 'close']);
  });

  test("an input method's keys, and Shift+Enter, are left alone", () => {
    expect(skillKey(key('Enter', { isComposing: true }), { ...list, selected: 1 })).toBeUndefined();
    expect(skillKey(key('Enter', { shiftKey: true }), { ...list, selected: 1 })).toBeUndefined();
  });
});
