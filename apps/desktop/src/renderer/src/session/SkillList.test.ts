import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { findSkills, type SkillEntry } from './skill-list';
import { listSays, SkillInk, SkillListCard } from './SkillList';
import type { SkillListView } from './use-skill-list';

const entry = (name: string, more: Partial<SkillEntry> = {}): SkillEntry => ({ sign: '/', name, description: null, expects: null, source: 'project', hidesProject: false, ...more });
const nothing = () => {};
const draw = (entries: SkillEntry[], typed = '', more: Partial<SkillListView> = {}) =>
  renderToStaticMarkup(
    createElement(SkillListCard, {
      view: { id: 'x', harness: 'claude', sends: true, state: 'ready', rows: findSkills(entries, typed), selected: 0, typed, byKey: true, uses: new Map(), onSelect: nothing, onPick: nothing, onRetry: nothing, onClose: nothing, ...more },
    }),
  );

describe('the list', () => {
  test('is a listbox of options, the one picked out selected', () => {
    const html = draw([entry('deploy'), entry('tidy')]);
    expect(html).toMatch(/role="listbox" id="x-list"/);
    expect(html).toMatch(/id="x-row-0"[^>]*role="option" aria-selected="true"/);
    expect(html).toMatch(/id="x-row-1"[^>]*role="option" aria-selected="false"/);
    expect(html).toContain('A to Z');
  });

  test('marks the letters typed, across a plugin and its skill too, and drops the heading', () => {
    expect(draw([entry('deploy')], 'dep')).toContain('<mark>dep</mark>loy');
    expect(draw([entry('qa:test')], 'qa:te')).toMatch(/<mark>qa:<\/mark>.*<mark>te<\/mark>st/);
    expect(draw([entry('deploy')], 'dep')).not.toContain('A to Z');
  });

  test('each group has its heading once, and the panel how often it was used', () => {
    const entries = [entry('deploy'), entry('tidy'), entry('ship')];
    const uses = new Map([['tidy', 41], ['ship', 1]]);
    const html = draw(entries, '', { rows: findSkills(entries, '', uses), uses });
    expect(html.match(/skill-heading/g)).toHaveLength(2);
    expect(html).toMatch(/Most used.*tidy.*ship.*A to Z.*deploy/s);
    expect(html).toContain('<dt>Used</dt><dd>41 times</dd>');
    expect(draw(entries, '', { rows: findSkills(entries, '', uses), uses, selected: 1 })).toContain('<dd>Once</dd>');
    expect(draw(entries)).not.toContain('Used');
  });

  test('a command only Terminal shows says that picking it goes there', () => {
    const html = draw([entry('config', { source: 'terminal', description: 'Settings' })], 'con');
    expect(html).toContain('Opens in Terminal');
    expect(html).toContain('Enter switches to Terminal and types it there for you.');
    expect(html).toContain('<dt>From</dt><dd>Terminal only</dd>');
  });

  test('the panel says what it does, what it expects and whose it is', () => {
    const html = draw([entry('kit:deploy', { source: 'plugin', description: 'Ships it', expects: '[where]' })]);
    expect(html).toContain('Ships it.');
    expect(html).toContain('<dt>Expects</dt><dd>[where]</dd>');
    expect(html).toContain('<dt>From</dt><dd>kit</dd>');
  });

  test("the panel warns that the project's skill of the name can't be reached", () => {
    expect(draw([entry('deploy', { source: 'yours', hidesProject: true })])).toContain('the project’s own /deploy can’t be reached');
    expect(draw([entry('deploy')])).not.toContain('can’t be reached');
  });

  test("a Codex agent's go by $, and only its own are spoken of", () => {
    const html = draw([entry('deploy', { sign: '$', source: 'yours', hidesProject: true })], '', { harness: 'codex' });
    expect(html).toContain('<div class="skill-full">$deploy</div>');
    expect(html).toContain('Codex runs yours');
    expect(draw([], '', { harness: 'codex', state: 'empty' })).toMatch(/No skills in this project yet\.<\/b>(?! Claude)/);
    expect(draw([], '', { harness: 'codex', state: 'empty' })).not.toContain('No skill or command matches');
  });

  test('where Enter does not send, says a name not found would be plain text', () => {
    expect(draw([], 'shipit', { sends: false })).toContain('It would go as plain text.');
  });

  test('the row picked out is described by what the panel says of it', () => {
    const html = draw([entry('deploy', { source: 'yours', description: 'Ships it', hidesProject: true }), entry('tidy', { description: 'Tidies' })]);
    expect(html).toMatch(/id="x-row-0"[^>]*aria-describedby="x-about x-warning"/);
    expect(html).toMatch(/<p id="x-about"[^>]*>Ships it\./);
    expect(html).toMatch(/<p id="x-warning"/);
    expect(html.match(/aria-describedby/g)).toHaveLength(1);
    expect(draw([entry('tidy')])).not.toContain('aria-describedby');
  });

  test('a screen reader hears what it says in place of rows, and nothing with some', () => {
    const view = (more: Partial<SkillListView>): SkillListView => ({ id: 'x', harness: 'claude', sends: true, state: 'ready', rows: [], selected: 0, typed: '', byKey: true, uses: new Map(), onSelect: nothing, onPick: nothing, onRetry: nothing, onClose: nothing, ...more });
    expect(listSays(undefined)).toBe('');
    expect(listSays(view({ state: 'failed' }))).toContain('Couldn’t read the skills');
    expect(listSays(view({ typed: 'shipit' }))).toContain('No skill or command matches /shipit');
    expect(listSays(view({ rows: findSkills([entry('deploy')], '') }))).toBe('');
    expect(listSays(view({ typed: 'shipit', sends: false }))).toContain('It would go as plain text.');
    expect(listSays(view({ state: 'failed', harness: 'codex' }))).toContain('Type $ and the whole name');
    expect(listSays(view({ state: 'empty', harness: 'codex' }))).toBe('No skills in this project yet.');
  });

  test("a file's words are drawn as text, never as HTML", () => {
    const html = draw([entry('deploy', { description: '<img src=x onerror=alert(1)>', expects: '<b>x</b>' })]);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>x');
  });

  test('says why it has nothing to show', () => {
    expect(draw([], '', { state: 'loading' })).toContain('Reading this agent’s skills…');
    expect(draw([], 'x', { state: 'failed' })).toMatch(/Couldn’t read the skills\..*Try again/);
    expect(draw([], 'shipit')).toContain('No skill or command matches <b>/shipit</b>. Enter sends it as it is.');
    expect(draw([entry('clear', { source: 'command' })], '', { state: 'empty' })).toMatch(/No skills in this project yet\..*role="listbox"/);
  });
});

describe('the name in the box', () => {
  const ink = (text: string) => renderToStaticMarkup(createElement(SkillInk, { text, led: entry('deploy', { expects: '[where]' }), className: 'composer-input', ref: createRef<HTMLDivElement>() }));

  test('is coloured, with what it expects after it until that is typed', () => {
    expect(ink('/deploy ')).toMatch(/<span class="composer-skill">\/deploy<\/span> <span class="composer-expects">\[where\]<\/span>/);
    expect(ink('/deploy to test')).not.toContain('[where]');
  });
});
