// A review page: what an agent writes with `set_review` for one pull request, in tabs of the page's building blocks and
// a review's own (markdown, findings, code, files, a quote, a draft, its rounds), with buttons on the tab foot. Kept per
// agent and per pull request in `agent_records`, as a row of kind `review` keyed by the pull request's `owner/repo#n`.
// Each write replaces the last whole; what the earlier ones said is kept, in short, for the rounds block.
import type { DatabaseSync } from 'node:sqlite';
import { isGitHubRepo, pullRequestKey, pullRequestOfUrl, type PullRequestRef } from '@agent-board/tracker';
import { blockFor, FALLBACK_ICON, iconOf, listOf, onlyKeys, optionalText, text, type Source } from './agent-page.ts';
import { isObject } from './json.ts';
import { invalidParams, paramsObject } from './params.ts';
import type { RpcHandlers } from './rpc.ts';
import {
  CODE_LINE_SIGNS,
  DRAFT_EVENTS,
  FINDING_SEVERITIES,
  MAX_BUTTON_ID,
  MAX_BUTTON_LABEL,
  MAX_CODE_LINE,
  MAX_CODE_LINES,
  MAX_DRAFT_COMMENT,
  MAX_DRAFT_COMMENTS,
  MAX_FILE_NOTE,
  MAX_FILE_ROWS,
  MAX_FINDING_BUTTONS,
  MAX_FINDING_CODE,
  MAX_FINDING_ID,
  MAX_FINDING_TITLE,
  MAX_FINDING_WHY,
  MAX_PAGE_TITLE,
  MAX_QUOTE_FROM,
  MAX_REVIEW_BUTTONS,
  MAX_REVIEW_FINDINGS,
  MAX_REVIEW_HISTORY,
  MAX_REVIEW_PRESSES,
  MAX_REVIEW_MARKDOWN,
  MAX_REVIEW_PATH,
  MAX_REVIEW_ROUND,
  MAX_REVIEW_TAB_BLOCKS,
  MAX_REVIEW_TAB_NAME,
  MAX_REVIEW_TABS,
  PAGE_BLOCK_KINDS,
  PAGE_ICONS,
  PRESS_STATES,
  REVIEW_BLOCK_KINDS,
  REVIEW_VERDICTS,
  type AgentRecord,
  type DaemonMethods,
  type Finding,
  type FindingSeverity,
  type PastReview,
  type ReviewBlock,
  type ReviewButton,
  type ReviewPage,
  type ReviewPageUpdatedEvent,
  type PressReply,
  type PressState,
  type ReviewPress,
  type ReviewTab,
  type ReviewVerdict,
} from './protocol.ts';
import { errorMessage } from './text-words.ts';

/** A review page's rows in `agent_records`. A daemon that doesn't know the kind leaves them alone. */
const REVIEW_KIND = 'review';

/** A review page as it is checked and written, before the store keys it and stamps it. */
export type CheckedReview = Pick<ReviewPage, 'verdict' | 'round' | 'tabs' | 'buttons'>;

export interface ReviewPageStore {
  /** The agent's review page of the pull request `pr` (`owner/repo#n`); undefined for none, or one this daemon can't read. */
  get(sessionId: string, pr: string): ReviewPage | undefined;
  /** Every review page, or the agent's, oldest first. */
  list(sessionId?: string): ReviewPage[];
  /** Writes the agent's review page of `pr`, replacing the one it had there; the page as stored. */
  put(sessionId: string, pr: string, review: CheckedReview): ReviewPage;
  /** Drops the agent's review page of `pr`, and what its earlier writes said; false when it had none. */
  clear(sessionId: string, pr: string): boolean;
  /**
   * Changes the presses of the agent's review page of `pr` (`change` takes them oldest first and gives them back),
   * keeping the newest `MAX_REVIEW_PRESSES`, with no new write: the page as it is now, or undefined for none.
   */
  updatePresses(sessionId: string, pr: string, change: (presses: ReviewPress[]) => ReviewPress[]): ReviewPage | undefined;
  /** Keeps the commit `page` was written on, with no new write; does nothing once it was written again or cleared. */
  keepCommit(page: Pick<ReviewPage, 'sessionId' | 'pr' | 'writtenAt'>, commit: string): void;
}

interface ReviewRow {
  session_id: string;
  key: string;
  data: string;
  recorded_at: string;
}

/** A commit in full: SHA-1, or SHA-256 in a repo that uses it. */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Reads the head of a page's pull request just after the page is written, and keeps it with the page. The write never
 * waits for it, nor fails with it: a page whose head can't be read has no commit, and `log` hears why.
 */
export async function keepReviewedCommit(
  store: Pick<ReviewPageStore, 'keepCommit'>,
  page: ReviewPage,
  readHead: (ref: PullRequestRef) => Promise<string>,
  log: (message: string) => void,
): Promise<void> {
  const at = page.pr.lastIndexOf('#');
  try {
    store.keepCommit(page, await readHead({ repo: page.pr.slice(0, at), number: Number(page.pr.slice(at + 1)) }));
  } catch (error) {
    log(`could not keep the commit of the review page of ${page.pr}: ${errorMessage(error)}`);
  }
}

/** The store; `changed` hears each write and drop, to tell the windows. */
export function createReviewPageStore(db: DatabaseSync, changed: (event: ReviewPageUpdatedEvent) => void = () => {}): ReviewPageStore {
  const columns = 'SELECT session_id, key, data, recorded_at FROM agent_records';
  const selectOne = db.prepare(`${columns} WHERE session_id = ? AND kind = ? AND key = ?`);
  const selectOf = db.prepare(`${columns} WHERE session_id = ? AND kind = ? ORDER BY recorded_at, rowid`);
  const selectAll = db.prepare(`${columns} WHERE kind = ? ORDER BY recorded_at, rowid`);
  const upsert = db.prepare(
    `INSERT INTO agent_records (session_id, kind, key, data) VALUES (?, ?, ?, ?)
     ON CONFLICT (session_id, kind, key) DO UPDATE SET data = excluded.data, deleted_at = NULL,
       recorded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  );
  const deleteOne = db.prepare('DELETE FROM agent_records WHERE session_id = ? AND kind = ? AND key = ?');
  // Leaves `recorded_at` as it was: a press is not a write of the page.
  const updateData = db.prepare('UPDATE agent_records SET data = ? WHERE session_id = ? AND kind = ? AND key = ?');
  const rowOf = (sessionId: string, pr: string) => selectOne.get(sessionId, REVIEW_KIND, pr) as ReviewRow | undefined;
  const get = (sessionId: string, pr: string) => {
    const row = rowOf(sessionId, pr);
    return row === undefined ? undefined : reviewOfRow(row);
  };
  return {
    get,
    list: (sessionId) =>
      ((sessionId === undefined ? selectAll.all(REVIEW_KIND) : selectOf.all(sessionId, REVIEW_KIND)) as unknown as ReviewRow[]).flatMap((row) => reviewOfRow(row) ?? []),
    put(sessionId, pr, review) {
      const row = rowOf(sessionId, pr);
      const was = row === undefined ? undefined : reviewOfRow(row);
      const history = row === undefined ? [] : [...historyOf(row), ...(was === undefined ? [] : [pastOf(was)])].slice(-MAX_REVIEW_HISTORY);
      const presses = row === undefined ? [] : pressesOf(parsed(row.data));
      upsert.run(sessionId, REVIEW_KIND, pr, JSON.stringify({ ...review, history, presses }));
      const written = get(sessionId, pr)!;
      changed({ type: 'reviewPage.updated', sessionId, pr, review: written });
      return written;
    },
    clear(sessionId, pr) {
      if (deleteOne.run(sessionId, REVIEW_KIND, pr).changes === 0) return false;
      changed({ type: 'reviewPage.updated', sessionId, pr, review: null });
      return true;
    },
    updatePresses(sessionId, pr, change) {
      const row = rowOf(sessionId, pr);
      const data = row === undefined ? undefined : parsed(row.data);
      if (row === undefined || !isObject(data) || reviewOfRow(row) === undefined) return undefined;
      const presses = change(pressesOf(data)).slice(-MAX_REVIEW_PRESSES);
      updateData.run(JSON.stringify({ ...data, presses }), sessionId, REVIEW_KIND, pr);
      const now = get(sessionId, pr)!;
      changed({ type: 'reviewPage.updated', sessionId, pr, review: now });
      return now;
    },
    keepCommit({ sessionId, pr, writtenAt }, commit) {
      const row = rowOf(sessionId, pr);
      const data = row === undefined ? undefined : parsed(row.data);
      if (!COMMIT.test(commit) || row?.recorded_at !== writtenAt || !isObject(data)) return;
      updateData.run(JSON.stringify({ ...data, commit }), sessionId, REVIEW_KIND, pr);
      changed({ type: 'reviewPage.updated', sessionId, pr, review: get(sessionId, pr)! });
    },
  };
}

/** `reviewPage.read`: the review pages the windows draw. */
export function reviewPageHandlers<Context>(store: Pick<ReviewPageStore, 'list'>): RpcHandlers<Pick<DaemonMethods, 'reviewPage.read'>, Context> {
  return {
    'reviewPage.read': (params) => {
      const p = params === undefined ? {} : paramsObject(params);
      const { sessionId } = p;
      if (sessionId !== undefined && typeof sessionId !== 'string') throw invalidParams('sessionId must be a string');
      return store.list(sessionId);
    },
  };
}

/**
 * The pull request a review page is of, as its key (`owner/repo#n` in lower case): `pr` as `owner/repo#n` or a pull
 * request's URL, or `#n` of one the agent has recorded; left out, the one pull request it has.
 */
export function reviewPullRequest(pr: unknown, records: readonly AgentRecord[]): string {
  const own = records.flatMap((record) => (record.kind === 'pr' && record.deletedAt === null ? [record.key] : []));
  if (pr === undefined) {
    if (own.length === 1) return own[0]!;
    if (own.length === 0) throw invalidParams('give pr, as owner/repo#n: you have no pull request recorded to review');
    throw invalidParams(`give pr: you have ${own.length} pull requests, ${own.join(', ')}`);
  }
  if (typeof pr !== 'string') throw invalidParams('pr must be a string: owner/repo#n, a pull request URL, or #n of one you have');
  const given = pr.trim();
  const named = /^(.+)#(\d+)$/.exec(given);
  if (named !== null && isGitHubRepo(named[1]!) && isPullRequestNumber(named[2]!)) return pullRequestKey({ repo: named[1]!, number: Number(named[2]) });
  const ofUrl = pullRequestOfUrl(given);
  if (ofUrl !== undefined) return pullRequestKey(ofUrl);
  const number = /^#?(\d+)$/.exec(given);
  if (number !== null && isPullRequestNumber(number[1]!)) {
    const matching = own.filter((key) => key.endsWith(`#${Number(number[1])}`));
    if (matching.length === 1) return matching[0]!;
    if (matching.length > 1) throw invalidParams(`pr ${given} could be ${matching.join(' or ')}: give it as owner/repo#n`);
    throw invalidParams(`you have no pull request ${given}: give it as owner/repo#n`);
  }
  throw invalidParams(`pr must be owner/repo#n, a pull request URL, or #n of one you have, not ${JSON.stringify(given)}`);
}

/** A pull request's number as written: a whole number from 1 that a number holds exactly, so its key is as written. */
const isPullRequestNumber = (digits: string) => Number.isSafeInteger(Number(digits)) && Number(digits) > 0;

/**
 * `board.setReview`'s review (its verdict, round, tabs and buttons), checked, as it is stored. A link's file is by its
 * real path from `cwd`, where the caller's session started. Refused with a message naming the tab, block and field.
 */
export function reviewFor(cwd: string, review: Record<string, unknown>): CheckedReview {
  const source = { cwd };
  onlyKeys(review, ['verdict', 'round', 'tabs', 'buttons'], 'review', source);
  const verdict = review.verdict;
  if (!(REVIEW_VERDICTS as readonly unknown[]).includes(verdict)) throw invalidParams(`verdict must be one of ${REVIEW_VERDICTS.join(', ')}`);
  const round = review.round === undefined || review.round === null ? null : wholeNumber(review, 'round', 'review', 1, MAX_REVIEW_ROUND);
  if (!Array.isArray(review.tabs) || review.tabs.length === 0) throw invalidParams('tabs must be a list of at least one tab');
  if (review.tabs.length > MAX_REVIEW_TABS) throw invalidParams(`at most ${MAX_REVIEW_TABS} tabs`);
  const tabs = review.tabs.map((tab, index) => tabFor(tab, `tab ${index + 1}`, source));
  const buttons = buttonsOf(review, 'review', MAX_REVIEW_BUTTONS, source);
  const checked = { verdict: verdict as ReviewVerdict, round, tabs, buttons };
  unique(findingsOf(checked).map((finding) => finding.id), 'finding id');
  unique([...buttons, ...findingsOf(checked).flatMap((finding) => finding.buttons)].map((button) => button.id), 'button id');
  return checked;
}

/** Refuses a value of `values` seen twice: ids are unique within the review. */
function unique(values: string[], what: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw invalidParams(`${what} ${value} is used twice; each is unique within the review`);
    seen.add(value);
  }
}

export const findingsOf = (review: Pick<CheckedReview, 'tabs'>): Finding[] =>
  review.tabs.flatMap((tab) => tab.blocks.flatMap((block) => (block.kind === 'findings' ? block.items : [])));

/** An earlier write, in short, for the rounds block: its verdict, round, findings by severity, and when. */
function pastOf(review: ReviewPage): PastReview {
  const findings = Object.fromEntries(FINDING_SEVERITIES.map((severity) => [severity, 0])) as Record<FindingSeverity, number>;
  for (const finding of findingsOf(review)) findings[finding.severity] += 1;
  return { verdict: review.verdict, round: review.round, findings, writtenAt: review.writtenAt };
}

/** The earlier writes a stored row remembers, each read as written; one this daemon can't read is left out. */
function historyOf(row: ReviewRow): PastReview[] {
  const data = parsed(row.data);
  if (!isObject(data) || !Array.isArray(data.history)) return [];
  return data.history.flatMap((past): PastReview[] => {
    if (!isObject(past) || typeof past.writtenAt !== 'string') return [];
    const counts = isObject(past.findings) ? past.findings : {};
    const findings = Object.fromEntries(
      FINDING_SEVERITIES.map((severity) => [severity, Number.isSafeInteger(counts[severity]) ? (counts[severity] as number) : 0]),
    ) as Record<FindingSeverity, number>;
    const verdict = (REVIEW_VERDICTS as readonly unknown[]).includes(past.verdict) ? (past.verdict as ReviewVerdict) : 'none';
    return [{ verdict, round: Number.isSafeInteger(past.round) ? (past.round as number) : null, findings, writtenAt: past.writtenAt }];
  });
}

/** The presses a stored page keeps, each read as written; one this daemon can't read is left out. */
function pressesOf(data: unknown): ReviewPress[] {
  if (!isObject(data) || !Array.isArray(data.presses)) return [];
  return data.presses.slice(-MAX_REVIEW_PRESSES).flatMap((press): ReviewPress[] => {
    if (!isObject(press)) return [];
    const { id, buttonId, findingId, label, note, state, at } = press;
    if (typeof id !== 'string' || typeof buttonId !== 'string' || typeof label !== 'string' || typeof at !== 'string') return [];
    if (!(PRESS_STATES as readonly unknown[]).includes(state)) return [];
    const reply = replyOf(press.reply);
    if (reply === undefined) return [];
    const finding = typeof findingId === 'string' ? findingId : null;
    return [{ id, buttonId, findingId: finding, label, note: typeof note === 'string' ? note : null, state: state as PressState, at, reply }];
  });
}

/** A stored press's reply: null for none, undefined for one this daemon can't read. */
function replyOf(reply: unknown): PressReply | null | undefined {
  if (reply === null || reply === undefined) return null;
  if (!isObject(reply) || typeof reply.text !== 'string' || typeof reply.ok !== 'boolean' || typeof reply.at !== 'string') return undefined;
  return { text: reply.text, link: typeof reply.link === 'string' ? reply.link : null, ok: reply.ok, at: reply.at };
}

function parsed(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/**
 * A stored review page, as this daemon reads it; undefined for one it can't, or one with no tab it can draw. Each tab,
 * block and button is read as a written one is checked, so what reaches a window has the shape it draws: a field it
 * doesn't know is let go, a block or button it can't read left out. Its rounds blocks are filled from the earlier writes.
 */
function reviewOfRow(row: ReviewRow): ReviewPage | undefined {
  const data = parsed(row.data);
  if (!isObject(data) || !Array.isArray(data.tabs)) return undefined;
  const history = historyOf(row);
  const tabs = data.tabs.slice(0, MAX_REVIEW_TABS).flatMap((tab) => readable(() => tabFor(tab, 'stored tab', 'stored'))).map((tab) => ({
    ...tab,
    blocks: tab.blocks.map((block) => (block.kind === 'rounds' ? { ...block, rounds: history } : block)),
  }));
  if (tabs.length === 0) return undefined;
  const verdict = (REVIEW_VERDICTS as readonly unknown[]).includes(data.verdict) ? (data.verdict as ReviewVerdict) : 'none';
  const round = Number.isSafeInteger(data.round) ? (data.round as number) : null;
  return { sessionId: row.session_id, pr: row.key, verdict, round, tabs, buttons: buttonsOf(data, 'review', MAX_REVIEW_BUTTONS, 'stored'),
    writtenAt: row.recorded_at,
    commit: typeof data.commit === 'string' && COMMIT.test(data.commit) ? data.commit : null,
    presses: pressesOf(data),
  };
}

/** `read()` as a list of one, or of none when it throws: a stored part this daemon can't read is left out. */
function readable<T>(read: () => T): T[] {
  try {
    return [read()];
  } catch {
    return [];
  }
}

function tabFor(tab: unknown, where: string, source: Source): ReviewTab {
  if (!isObject(tab)) throw invalidParams(`${where} must be an object of name, icon and blocks`);
  onlyKeys(tab, ['name', 'icon', 'blocks'], where, source);
  const name = text(tab, 'name', where, MAX_REVIEW_TAB_NAME, source);
  const icon = iconOf(tab.icon, where, source) ?? (source === 'stored' ? FALLBACK_ICON : null);
  if (icon === null) throw invalidParams(`${where}: icon must be one of ${PAGE_ICONS.join(', ')}`);
  if (!Array.isArray(tab.blocks) || tab.blocks.length === 0) throw invalidParams(`${where}: blocks must be a list of at least one block`);
  if (source !== 'stored' && tab.blocks.length > MAX_REVIEW_TAB_BLOCKS) throw invalidParams(`${where}: at most ${MAX_REVIEW_TAB_BLOCKS} blocks`);
  const blocks =
    source === 'stored'
      ? tab.blocks.slice(0, MAX_REVIEW_TAB_BLOCKS).flatMap((block) => readable(() => reviewBlockFor(block, 'stored block', source)))
      : tab.blocks.map((block, index) => reviewBlockFor(block, `${where}, block ${index + 1}`, source));
  if (blocks.length === 0) throw invalidParams(`${where}: no block`);
  return { name, icon, blocks };
}

/** The fields each kind of a review's own block takes, besides `kind`, `title` and `icon`: no tone, as its colours are the app's. */
const REVIEW_BLOCK_FIELDS: Record<(typeof REVIEW_BLOCK_KINDS)[number], readonly string[]> = {
  markdown: ['text'],
  findings: ['items'],
  code: ['file', 'start', 'end', 'lines'],
  files: ['rows'],
  quote: ['from', 'text'],
  draft: ['event', 'body', 'comments'],
  rounds: [],
};

/** A block of a tab: one of the page's, checked as a page's is (`blockFor`), or one of a review's own. */
function reviewBlockFor(block: unknown, where: string, source: Source): ReviewBlock {
  if (!isObject(block)) throw invalidParams(`${where} must be an object with a kind`);
  const kind = block.kind as ReviewBlock['kind'];
  if ((PAGE_BLOCK_KINDS as readonly unknown[]).includes(kind)) return blockFor(block, where, source);
  if (!(REVIEW_BLOCK_KINDS as readonly unknown[]).includes(kind)) {
    throw invalidParams(`${where}: kind must be one of ${[...PAGE_BLOCK_KINDS, ...REVIEW_BLOCK_KINDS].join(', ')}`);
  }
  const reviewKind = kind as (typeof REVIEW_BLOCK_KINDS)[number];
  const at = `${where} (${reviewKind})`;
  onlyKeys(block, ['kind', 'title', 'icon', ...REVIEW_BLOCK_FIELDS[reviewKind]], at, source);
  const base = { title: optionalText(block, 'title', at, MAX_PAGE_TITLE, source), icon: iconOf(block.icon, at, source) };
  switch (reviewKind) {
    case 'markdown':
      return { ...base, kind: reviewKind, text: text(block, 'text', at, MAX_REVIEW_MARKDOWN, source, true) };
    case 'quote':
      return { ...base, kind: reviewKind, from: text(block, 'from', at, MAX_QUOTE_FROM, source), text: text(block, 'text', at, MAX_REVIEW_MARKDOWN, source, true) };
    case 'findings':
      return { ...base, kind: reviewKind, items: listOf(block, 'items', at, MAX_REVIEW_FINDINGS).map((item, index) => findingFor(item, `${at}, finding ${index + 1}`, source)) };
    case 'code': {
      const start = wholeNumber(block, 'start', at, 1);
      const end = wholeNumber(block, 'end', at, start);
      const lines = listOf(block, 'lines', at, MAX_CODE_LINES).map((line, index) => {
        const of = `${at}, line ${index + 1}`;
        if (!isObject(line)) throw invalidParams(`${of} must be an object of sign and text`);
        onlyKeys(line, ['sign', 'text'], of, source);
        if (typeof line.text === 'string' && /[\r\n]/.test(line.text)) throw invalidParams(`${of}: text is one line`);
        return { sign: oneOf(line.sign, CODE_LINE_SIGNS, of, 'sign'), text: optionalText(line, 'text', of, MAX_CODE_LINE, source, 'code') ?? '' };
      });
      // The gutter numbers the lines that aren't removed from start, or every line when all are removed.
      const kept = lines.filter((line) => line.sign !== 'removed').length;
      const numbered = kept === 0 ? lines.length : kept;
      if (end - start + 1 !== numbered) {
        throw invalidParams(`${at}: start to end is ${end - start + 1} lines, but it numbers ${numbered}: its lines not removed, or all of them when every one is`);
      }
      return { ...base, kind: reviewKind, file: text(block, 'file', at, MAX_REVIEW_PATH, source), start, end, lines };
    }
    case 'files':
      return {
        ...base,
        kind: reviewKind,
        rows: listOf(block, 'rows', at, MAX_FILE_ROWS).map((row, index) => {
          const of = `${at}, row ${index + 1}`;
          if (!isObject(row)) throw invalidParams(`${of} must be an object of path, added, removed and note`);
          onlyKeys(row, ['path', 'added', 'removed', 'note'], of, source);
          return {
            path: text(row, 'path', of, MAX_REVIEW_PATH, source),
            added: wholeNumber(row, 'added', of, 0),
            removed: wholeNumber(row, 'removed', of, 0),
            note: optionalText(row, 'note', of, MAX_FILE_NOTE, source),
          };
        }),
      };
    case 'draft': {
      const comments = block.comments === undefined || block.comments === null ? [] : block.comments;
      if (!Array.isArray(comments)) throw invalidParams(`${at}: comments must be a list`);
      if (comments.length > MAX_DRAFT_COMMENTS) throw invalidParams(`${at}: at most ${MAX_DRAFT_COMMENTS} comments`);
      return {
        ...base,
        kind: reviewKind,
        event: oneOf(block.event, DRAFT_EVENTS, at, 'event'),
        body: optionalText(block, 'body', at, MAX_REVIEW_MARKDOWN, source, true),
        comments: comments.map((comment, index) => {
          const of = `${at}, comment ${index + 1}`;
          if (!isObject(comment)) throw invalidParams(`${of} must be an object of file, line and body`);
          onlyKeys(comment, ['file', 'line', 'body'], of, source);
          return { file: text(comment, 'file', of, MAX_REVIEW_PATH, source), line: wholeNumber(comment, 'line', of, 1), body: text(comment, 'body', of, MAX_DRAFT_COMMENT, source, true) };
        }),
      };
    }
    case 'rounds':
      return { ...base, kind: reviewKind, rounds: [] };
  }
}

function findingFor(item: unknown, where: string, source: Source): Finding {
  if (!isObject(item)) throw invalidParams(`${where} must be an object of id, severity, title, file, line and why`);
  onlyKeys(item, ['id', 'severity', 'title', 'file', 'line', 'why', 'code', 'buttons'], where, source);
  return {
    id: idOf(item, where, MAX_FINDING_ID, source),
    severity: oneOf(item.severity, FINDING_SEVERITIES, where, 'severity'),
    title: text(item, 'title', where, MAX_FINDING_TITLE, source),
    file: text(item, 'file', where, MAX_REVIEW_PATH, source),
    line: wholeNumber(item, 'line', where, 1),
    why: text(item, 'why', where, MAX_FINDING_WHY, source, true),
    code: optionalText(item, 'code', where, MAX_FINDING_CODE, source, 'code'),
    buttons: buttonsOf(item, where, MAX_FINDING_BUTTONS, source),
  };
}

/**
 * The `buttons` of `fields`, at most `max`: each a label and an id, never a command, so a field such as `command` is
 * refused. A stored button this daemon can't read is left out.
 */
function buttonsOf(fields: Record<string, unknown>, where: string, max: number, source: Source): ReviewButton[] {
  const { buttons } = fields;
  if (buttons === undefined || buttons === null) return [];
  if (!Array.isArray(buttons)) throw invalidParams(`${where}: buttons must be a list`);
  if (source === 'stored') return buttons.slice(0, max).flatMap((button) => readable(() => buttonFor(button, 'stored button', source)));
  if (buttons.length > max) throw invalidParams(`${where}: at most ${max} buttons`);
  return buttons.map((button, index) => buttonFor(button, `${where}, button ${index + 1}`, source));
}

function buttonFor(button: unknown, where: string, source: Source): ReviewButton {
  if (!isObject(button)) throw invalidParams(`${where} must be an object of id and label`);
  onlyKeys(button, ['id', 'label', 'primary', 'confirm'], where, source);
  return {
    id: idOf(button, where, MAX_BUTTON_ID, source),
    label: text(button, 'label', where, MAX_BUTTON_LABEL, source),
    primary: flag(button, 'primary', where),
    confirm: flag(button, 'confirm', where),
  };
}

/** An id: letters and digits, with `.`, `_`, `/` and `-` between, at most `max` characters ("ask-author/f1"). */
function idOf(fields: Record<string, unknown>, where: string, max: number, source: Source): string {
  const id = text(fields, 'id', where, max, source);
  if (!/^[A-Za-z0-9][\w./-]*$/.test(id)) throw invalidParams(`${where}: id is letters, digits, and . _ / - after the first`);
  return id;
}

function flag(fields: Record<string, unknown>, name: string, where: string): boolean {
  const value = fields[name];
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw invalidParams(`${where}: ${name} must be true or false`);
  return value;
}

function oneOf<const Choices extends readonly string[]>(value: unknown, choices: Choices, where: string, name: string): Choices[number] {
  if ((choices as readonly unknown[]).includes(value)) return value as Choices[number];
  throw invalidParams(`${where}: ${name} must be one of ${choices.join(', ')}`);
}

/** Field `name` of `fields`: a whole number from `min`, and at most `max` if given. */
function wholeNumber(fields: Record<string, unknown>, name: string, where: string, min: number, max?: number): number {
  const value = fields[name];
  const range = max === undefined ? `from ${min}` : `from ${min} to ${max}`;
  if (!Number.isSafeInteger(value) || (value as number) < min || (max !== undefined && (value as number) > max)) {
    throw invalidParams(`${where}: ${name} must be a whole number ${range}`);
  }
  return value as number;
}
