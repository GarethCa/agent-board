import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from '../src/migrate.ts';
import { createOutbox, DELIVERED_KEPT_MS } from '../src/outbox.ts';

/** When each test's clock stands, in ms. */
const AT = Date.parse('2026-12-11T10:00:00Z');

/** A migrated database with the agents `ids`, and a clock that stands where `at` says. */
function database(ids: string[] = ['a', 'b']) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.exec(`INSERT INTO boards (id, name, color, position, created_at, owner) VALUES ('brd', 'Main', '#4c6ef5', 0, '2026-12-01', 'me');
    INSERT INTO zones (id, board_id, repo_root, folder, name, color, x, y, width, height) VALUES ('z', 'brd', '/code/app', '', 'app', '#4c6ef5', 0, 0, 300, 200)`);
  for (const id of ids) {
    db.exec(`INSERT INTO sessions (id, harness, hook_token_sha256, cwd) VALUES ('${id}', 'claude', 'h-${id}', '/w');
      INSERT INTO agents (session_id, board_id, zone_id, repo_root, codex_bypass_hook_trust, name, description, branch, worktree, state)
        VALUES ('${id}', 'brd', 'z', '/code/app', 0, '${id}', 'Do it', '${id}', '/w', 'idle');`);
  }
  const clock = { at: new Date('2026-12-11T10:00:00Z') };
  return { db, clock, now: () => clock.at };
}

describe('the outbox', () => {
  it('keeps each message, oldest first, with a key of its own, until it is delivered', () => {
    const { db, now } = database();
    const outbox = createOutbox(db, now);
    const first = outbox.add('a', { text: 'First', from: 'b' });
    const second = outbox.add('a', { text: 'Second' });
    expect(first.key).toMatch(/^[0-9a-f]{10}$/);
    expect(second.key).not.toBe(first.key);
    expect(outbox.all()).toEqual([
      { id: first.id, key: first.key, sessionId: 'a', text: 'First', from: 'b', since: AT },
      { id: second.id, key: second.key, sessionId: 'a', text: 'Second', since: AT },
    ]);
    expect(outbox.waiting('a')).toBe(2);

    outbox.typed(first.id, { path: '/t/a.jsonl', at: 120 });
    expect(outbox.all()[0]).toMatchObject({ text: 'First', typed: { path: '/t/a.jsonl', at: 120 } });
    outbox.delivered(first.id);
    expect(outbox.all().map(({ text }) => text)).toEqual(['Second']);
    expect(outbox.waiting('a')).toBe(1);
  });

  it('outlives the daemon: a new one finds what was waiting, typed or not', () => {
    const { db, now } = database();
    const before = createOutbox(db, now);
    const typed = before.add('a', { text: 'Typed' });
    before.add('b', { text: 'Waiting', about: 'a', lost: 2 });
    before.typed(typed.id, undefined);
    expect(createOutbox(db, now).all()).toMatchObject([
      { text: 'Typed', sessionId: 'a', typed: null },
      { text: 'Waiting', sessionId: 'b', about: 'a', lost: 2 },
    ]);
  });

  it('keeps that a message was withdrawn once its text went in, for the next daemon', () => {
    const { db, now } = database();
    const before = createOutbox(db, now);
    const { id } = before.add('a', { text: 'Typed' });
    before.typed(id, undefined);
    before.withdrawn(id);
    expect(createOutbox(db, now).all()).toMatchObject([{ text: 'Typed', typed: null, withdrawn: true }]);
  });

  it('adds nothing for a key it has: says whether that one still waits or was delivered', () => {
    const { db, now } = database();
    const outbox = createOutbox(db, now);
    const sent = outbox.add('a', { text: 'Once' }, 'client-key-1');
    expect(sent).toEqual({ id: sent.id, key: 'client-key-1' });
    expect(outbox.add('a', { text: 'Once' }, 'client-key-1')).toEqual({ id: sent.id, key: 'client-key-1', duplicate: 'waiting' });
    outbox.delivered(sent.id);
    expect(outbox.add('a', { text: 'Once' }, 'client-key-1')).toEqual({ id: sent.id, key: 'client-key-1', duplicate: 'delivered' });
    expect(outbox.all()).toEqual([]);
  });

  it('puts one typed but never taken up back to be typed again, and never takes back one delivered', () => {
    const { db, now } = database();
    const outbox = createOutbox(db, now);
    const one = outbox.add('a', { text: 'Again' });
    outbox.typed(one.id, { path: '/t', at: 1 });
    outbox.untyped(one.id);
    expect(outbox.all()).toEqual([{ id: one.id, key: one.key, sessionId: 'a', text: 'Again', since: AT }]);
    outbox.delivered(one.id);
    outbox.typed(one.id, { path: '/t', at: 2 });
    outbox.untyped(one.id);
    expect(outbox.all()).toEqual([]);
  });

  it('gives a message new text only while it is still to be typed', () => {
    const { db, now } = database();
    const outbox = createOutbox(db, now);
    const one = outbox.add('a', { text: 'First' });
    expect(outbox.retext(one.id, 'First\n\nSecond')).toBe(true);
    outbox.typed(one.id, { path: '/t', at: 1 });
    expect(outbox.retext(one.id, 'Third')).toBe(false);
    expect(createOutbox(db, now).all().map(({ text }) => text)).toEqual(['First\n\nSecond']);
  });

  it('keeps what a message is and whether it wakes its agent, after a restart too', () => {
    const { db, now } = database();
    createOutbox(db, now).add('a', { text: 'Hand-off', what: 'Hand-off from impl', wakes: true });
    createOutbox(db, now).add('a', { text: 'Notice', about: 'b' });
    createOutbox(db, now).add('a', { text: 'Check Slack', what: 'A scheduled run', wakes: true, wakesEnded: true });
    const [handOff, notice, run] = createOutbox(db, now).all();
    expect(handOff).toMatchObject({ text: 'Hand-off', what: 'Hand-off from impl', wakes: true });
    expect(handOff).not.toHaveProperty('wakesEnded');
    expect(notice).not.toHaveProperty('what');
    expect(notice).not.toHaveProperty('wakes');
    expect(run).toMatchObject({ what: 'A scheduled run', wakes: true, wakesEnded: true });
  });

  it("counts an agent's own messages toward its cap, never the board's notices", () => {
    const { db, now } = database();
    const outbox = createOutbox(db, now);
    outbox.add('a', { text: 'One' });
    outbox.add('a', { text: '[agent-board] Your message to b was not delivered', about: 'b' });
    outbox.add('b', { text: 'Other' });
    expect(outbox.waiting('a')).toBe(1);
  });

  it('forgets delivered rows a day old as it opens, and an agent deleted takes its rows', () => {
    const { db, clock, now } = database();
    const outbox = createOutbox(db, now);
    const old = outbox.add('a', { text: 'Old' }, 'old');
    outbox.delivered(old.id);
    outbox.add('b', { text: 'Gone with b' });
    clock.at = new Date(clock.at.getTime() + DELIVERED_KEPT_MS + 1);
    const again = createOutbox(db, now);
    expect(again.add('a', { text: 'Old' }, 'old').duplicate).toBeUndefined();
    db.exec("DELETE FROM agents WHERE session_id = 'b'");
    expect(again.all().map(({ text }) => text)).toEqual(['Old']);
  });

  it('takes in what the daemon before kept waiting, under keys of their own', () => {
    const db = new DatabaseSync(':memory:');
    const added = MIGRATIONS.findIndex((m) => m.name === 'outbox');
    expect(added).toBeGreaterThan(0);
    migrate(db, MIGRATIONS.slice(0, added));
    db.exec(`INSERT INTO boards (id, name, color, position, created_at, owner) VALUES ('brd', 'Main', '#4c6ef5', 0, '2026-12-01', 'me');
    INSERT INTO zones (id, board_id, repo_root, folder, name, color, x, y, width, height) VALUES ('z', 'brd', '/code/app', '', 'app', '#4c6ef5', 0, 0, 300, 200);
      INSERT INTO sessions (id, harness, hook_token_sha256, cwd) VALUES ('a', 'claude', 'h', '/w');
      INSERT INTO agents (session_id, board_id, zone_id, repo_root, codex_bypass_hook_trust, name, description, branch, worktree, state)
        VALUES ('a', 'brd', 'z', '/code/app', 0, 'a', 'Do it', 'a', '/w', 'idle');
      INSERT INTO waiting_messages (session_id, text, from_session_id, at) VALUES ('a', 'From the lead', 'lead', '2026-12-11T09:00:00Z');
      INSERT INTO waiting_messages (session_id, text, about_session_id, lost, at) VALUES ('a', 'A notice', 'b', 3, '2026-12-11T09:01:00Z');`);
    migrate(db);
    expect(createOutbox(db).all()).toMatchObject([
      { key: 'w1', sessionId: 'a', text: 'From the lead', from: 'lead' },
      { key: 'w2', sessionId: 'a', text: 'A notice', about: 'b', lost: 3 },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM waiting_messages').get()).toEqual({ n: 0 });
  });
});
