import { describe, expect, it } from 'vitest';
import type { Agent, AgentState, NeedsYouShows, PullRequest, HuddleWatch, HuddleWatchNews } from '@agent-board/daemon/protocol';
import { galleryAgent } from './TileGallery';
import { glanceFace, huddleGlanceFace } from './glance-tile';
import { calmFace } from './calm-tile';
import { crewLook, crewRow, crewTip, huddleHead, huddleStatus, huddleAsk, helperIcon, midRowFits, HUDDLE_ASK_KINDS, huddleAskKind, huddleFace, type HelperIcon, type HuddleAskKind } from './huddle';

const AT = '2026-11-14T09:00:00.000Z';
const SHOWS: NeedsYouShows = 'explicit';
const status = (summary: string) => ({ summary, progress: null, updatedAt: AT, setBy: null });
const pr = (number: number, state: PullRequest['state'] = 'open', checks: PullRequest['checks'] = 'passing'): PullRequest => ({ number, title: 'A change', url: '', state, checks });
const issue = { provider: 'linear', id: 'ACME-726', title: 'Huddles', url: '' } as Agent['issue'];
const chat = (state: AgentState, fields: Partial<Agent> = {}): Agent => ({ ...galleryAgent(state), sessionId: 'chat', name: 'ACME-726', huddleChat: true, issue, pullRequests: [], ...fields });
const helper = (id: string, state: AgentState, fields: Partial<Agent> = {}): Agent => ({
  ...galleryAgent(state),
  sessionId: id,
  name: id,
  huddle: 'chat',
  ledBy: 'chat',
  spawnedBy: 'chat',
  pullRequests: [],
  ...fields,
});
const ask = { question: 'Two minutes or five?', options: [], at: AT } as unknown as Agent['ask'];
const off = { tile: false, chat: false };
const watch = (fields: Partial<HuddleWatch> = {}): HuddleWatch => ({
  settings: { reviews: { tile: true, chat: false }, approvals: off, merge: off, checks: { tile: true, chat: false }, everyMinutes: 5, nextRound: true },
  pullRequest: { repo: 'acme/app', number: 648, url: '', state: 'open' },
  seen: null,
  news: [],
  ask: null,
  checkedAt: AT,
  problem: null,
  ...fields,
});
const news = (kind: HuddleWatchNews['kind'], text: string): HuddleWatchNews => ({ kind, text, at: AT, by: null });
const ready = { category: 'ready-for-review' as const, label: null, waitingOn: null, setAt: AT, setBy: null };

describe('the one thing a huddle asks for', () => {
  it('goes Needs you, then Ready to merge, then New review, then Working', () => {
    expect(HUDDLE_ASK_KINDS).toEqual(['needs-you', 'ready-to-merge', 'new-review', 'working']);
    const cases: [boolean, boolean, boolean, HuddleAskKind][] = [
      [true, true, true, 'needs-you'],
      [true, false, false, 'needs-you'],
      [false, true, true, 'ready-to-merge'],
      [false, true, false, 'ready-to-merge'],
      [false, false, true, 'new-review'],
      [false, false, false, 'working'],
    ];
    for (const [needsYou, readyToMerge, newReview, expected] of cases) expect(huddleAskKind({ needsYou, readyToMerge, newReview })).toBe(expected);
  });
});

describe('the huddle’s face', () => {
  it('heads with its issue and the issue’s title, and says what its chat is working to', () => {
    const face = huddleFace(chat('running', { status: status('Builder is adding the watch settings') }), [helper('builder', 'idle', { role: 'implementer' })], SHOWS);
    expect(face).toMatchObject({ ticketId: 'ACME-726', title: 'Huddles', ask: 'working', word: 'Builder working', flat: false, line: 'Builder is adding the watch settings', button: undefined });
  });

  it('falls back to the chat’s name with no issue, which a rename then changes', () => {
    expect(huddleFace(chat('running', { issue: null, name: 'Tidy the docs' }), [], SHOWS)).toMatchObject({ ticketId: undefined, title: 'Tidy the docs', renames: true });
  });

  it('offers no rename while its title is its issue’s', () => {
    expect(huddleFace(chat('running'), [], SHOWS).renames).toBe(false);
  });

  it('works while a helper does, though its chat sits idle', () => {
    const face = huddleFace(chat('idle', { status: null, lastMessage: null }), [helper('builder', 'running', { status: status('Writing the tests') })], SHOWS);
    expect(face).toMatchObject({ ask: 'working', word: 'Builder working', flat: false, line: 'Writing the tests' });
    expect(face.speaker.sessionId).toBe('builder');
  });

  it('rolls a helper’s question up into the huddle, and opens that helper', () => {
    const builder = helper('builder', 'waiting', { ask, lastMessage: 'Retry for two minutes or five?' });
    const face = huddleFace(chat('running'), [builder], SHOWS);
    expect(face).toMatchObject({ ask: 'needs-you', word: 'Builder needs you', flat: false, line: 'Retry for two minutes or five?', needsYouNow: true });
    expect(face.button).toEqual({ kind: 'open', label: 'Answer', prominent: true });
    expect(face.asker.sessionId).toBe('builder');
  });

  it('asks for the chat before a helper', () => {
    const face = huddleFace(chat('waiting', { ask, lastMessage: 'Which option?' }), [helper('builder', 'waiting', { ask })], SHOWS);
    expect(face.asker.sessionId).toBe('chat');
    expect(face.line).toBe('Which option?');
  });

  it('does not count a helper’s finished turn: that is its chat’s to handle', () => {
    expect(huddleFace(chat('running'), [helper('builder', 'waiting')], 'turns').ask).toBe('working');
  });

  it('is ready to merge once its chat says the work is ready, its pull request is open and its checks pass', () => {
    const face = huddleFace(chat('idle', { workCategory: ready, pullRequests: [pr(647)], status: status('Approved. Checks pass.') }), [helper('builder', 'done', { endedAt: AT })], SHOWS);
    expect(face).toMatchObject({ ask: 'ready-to-merge', word: 'Ready to merge', flat: false, line: 'Approved. Checks pass.' });
    expect(face.button).toEqual({ kind: 'merge', label: 'Merge', prominent: true });
    expect(face.pr?.number).toBe(647);
  });

  it('finds its pull request on a helper too', () => {
    expect(huddleFace(chat('idle', { workCategory: ready }), [helper('builder', 'idle', { pullRequests: [pr(648)] })], SHOWS)).toMatchObject({ ask: 'ready-to-merge', pr: { number: 648 } });
  });

  it('is not ready to merge while checks fail or run, the pull request is a draft, or something still works', () => {
    const notYet = (fields: Partial<Agent>, helpers: Agent[] = []) => huddleFace(chat('idle', { workCategory: ready, ...fields }), helpers, SHOWS).ask;
    expect(notYet({ pullRequests: [pr(1, 'open', 'failing')] })).toBe('working');
    expect(notYet({ pullRequests: [pr(1, 'open', 'pending')] })).toBe('working');
    expect(notYet({ pullRequests: [pr(1, 'draft')] })).toBe('working');
    expect(notYet({ pullRequests: [pr(1)] }, [helper('reviewer', 'running')])).toBe('working');
    expect(notYet({ pullRequests: [pr(1)], workCategory: null })).toBe('working');
  });

  it('asks for the user over a ready merge', () => {
    expect(huddleFace(chat('idle', { workCategory: ready, pullRequests: [pr(1)] }), [helper('builder', 'waiting', { ask })], SHOWS).ask).toBe('needs-you');
  });

  it('lies flat once its pull request merged, says so, and offers nothing', () => {
    const face = huddleFace(chat('idle', { pullRequests: [pr(645, 'merged')] }), [helper('builder', 'done', { endedAt: AT })], SHOWS);
    expect(face).toMatchObject({ ask: 'working', word: 'Done', flat: true, merged: true, line: 'Merged as #645.', button: undefined, pr: { number: 645 } });
  });

  it('still asks for the user after the merge', () => {
    const face = huddleFace(chat('waiting', { ask, pullRequests: [pr(645, 'merged')] }), [], SHOWS);
    expect(face).toMatchObject({ ask: 'needs-you', flat: false });
  });

  it('lies flat as a tile does when nothing works and nothing asks', () => {
    expect(huddleFace(chat('idle', { status: null }), [helper('builder', 'idle')], SHOWS)).toMatchObject({ word: 'Idle', flat: true });
  });

  it('wakes a paused chat', () => {
    const face = huddleFace(chat('hibernated', { hibernated: { at: AT, by: null, byId: null } }), [], SHOWS);
    expect(face).toMatchObject({ word: 'Paused', flat: true, button: { kind: 'wake', label: 'Wake', prominent: false } });
  });

  it('opens a failed chat, by a danger dot', () => {
    expect(huddleFace(chat('failed', { notice: 'It crashed.' }), [], SHOWS)).toMatchObject({ word: 'Failed', wordKind: 'failed', line: 'It crashed.', button: { kind: 'open', label: 'Open', prominent: false } });
  });

  it('wakes a chat that is done or exited on an error, with a plain Wake', () => {
    const wake = { kind: 'wake', label: 'Wake', prominent: false };
    expect(huddleFace(chat('done', { endedAt: AT }), [], SHOWS).button).toEqual(wake);
    expect(huddleFace(chat('failed', { endedAt: AT, exitCode: 1 }), [], SHOWS).button).toEqual(wake);
  });

  it('gives a chat its clock wakes Wake now, on hover only', () => {
    expect(huddleFace(chat('scheduled'), [], SHOWS).button).toEqual({ kind: 'wake', label: 'Wake now', prominent: false, onHover: true });
  });

  it('reads a chat a restart stopped as asleep, as a paused one: Stopped, with a plain Wake, asking nothing', () => {
    const face = huddleFace(chat('stopped-by-restart'), [helper('builder', 'hibernated')], SHOWS);
    expect(face).toMatchObject({ ask: 'working', word: 'Stopped', wordKind: 'rest', line: expect.stringMatching(/^Stopped by a restart · (just now|\d+ (min|h|d) ago)$/), button: { kind: 'wake', label: 'Wake', prominent: false } });
  });

  it('keeps to its chat while a helper a restart stopped sleeps: the helper asks nothing', () => {
    const face = huddleFace(chat('idle'), [helper('builder', 'stopped-by-restart')], SHOWS);
    expect(face).toMatchObject({ ask: 'working', word: 'Idle' });
    expect(face.asker.sessionId).toBe('chat');
    expect(face.helpers.map(({ sessionId, state }) => [sessionId, state])).toEqual([['builder', 'sleep']]);
  });

  it('lists its helpers as icons, in order', () => {
    const face = huddleFace(chat('running'), [helper('designer', 'done', { roleName: 'designer', endedAt: AT }), helper('builder', 'running', { role: 'implementer' }), helper('reviewer', 'idle', { role: 'reviewer', reviewOf: 'builder' })], SHOWS);
    expect(face.helpers.map(({ sessionId, kind, state }) => [sessionId, kind, state])).toEqual([
      ['designer', 'design', 'done'],
      ['builder', 'build', 'working'],
      ['reviewer', 'review', 'sleep'],
    ]);
  });
});

describe('the huddle’s watches', () => {
  it('asks New review with the review as its line and Read as its button, while its chat was not told', () => {
    const face = huddleFace(chat('running', { status: status('Adding the retries'), watch: watch({ news: [news('reviews', 'sam reviewed')], ask: 'new-review' }) }), [], SHOWS);
    expect(face).toMatchObject({ ask: 'new-review', word: 'New review', wordKind: 'new', line: 'sam reviewed on #648.', news: true });
    expect(face.button).toEqual({ kind: 'read', label: 'Read', prominent: true });
  });

  it('leaves a new review to Needs you and Ready to merge, which come first', () => {
    const face = huddleFace(chat('waiting', { ask, lastMessage: 'Which option?', watch: watch({ news: [news('reviews', 'sam approved')], ask: 'new-review' }) }), [], SHOWS);
    expect(face).toMatchObject({ ask: 'needs-you', line: 'Which option?', news: false });
  });

  it('says quiet news as its line, with a quiet Read, while it asks for nothing else', () => {
    const face = huddleFace(chat('idle', { status: null, lastMessage: null, watch: watch({ news: [news('checks', 'Checks failing: 1 of 3 passing')] }) }), [], SHOWS);
    expect(face).toMatchObject({ ask: 'working', line: 'Checks failing: 1 of 3 passing.', news: true });
    expect(face.button).toEqual({ kind: 'read', label: 'Read', prominent: false });
  });

  it('keeps its chat’s line when its chat was told the news, and its watch icons their own colour', () => {
    const told = watch({ settings: { ...watch().settings, reviews: { tile: true, chat: true } }, news: [news('reviews', 'sam approved')] });
    const face = huddleFace(chat('running', { status: status('Adding the retries'), watch: told }), [], SHOWS);
    expect(face).toMatchObject({ ask: 'working', line: 'Adding the retries', news: false, button: undefined });
    expect(face.watches.map(({ kind, tone }) => ({ kind, tone }))).toEqual([
      { kind: 'reviews', tone: 'quiet' },
      { kind: 'checks', tone: 'quiet' },
    ]);
  });

  it('in Simplified, hides its grey watches, and gives who builds its word back once none is left', () => {
    const review = watch({ news: [news('reviews', 'sam approved')], ask: 'new-review' });
    const reading = huddleFace(chat('running', { status: status('Adding the retries'), watch: review }), [], SHOWS, { simplified: true });
    expect(reading.watches.map(({ kind, tone }) => ({ kind, tone }))).toEqual([{ kind: 'reviews', tone: 'new' }]);
    const quiet = huddleFace(chat('running', { status: status('Adding the retries'), watch: watch() }), [], SHOWS, { simplified: true });
    expect(quiet).toMatchObject({ watches: [], buildsWord: true });
    expect(huddleFace(chat('running', { status: status('Adding the retries'), watch: watch() }), [], SHOWS).watches).toHaveLength(2);
  });

  it('marks a watch blue only while its tile offers Read', () => {
    const review = watch({ news: [news('reviews', 'sam approved')], ask: 'new-review' });
    const asking = huddleFace(chat('waiting', { ask, lastMessage: 'Which option?', watch: review }), [], SHOWS);
    expect(asking.watches.map(({ tone }) => tone)).toEqual(['quiet', 'quiet']);
    const reading = huddleFace(chat('running', { status: status('Adding the retries'), watch: review }), [], SHOWS);
    expect(reading.watches.map(({ tone }) => tone)).toEqual(['new', 'quiet']);
  });

  it('goes quiet once merged: its merge watch green, nothing blue and nothing to press', () => {
    const merged = watch({
      settings: { ...watch().settings, merge: { tile: true, chat: false } },
      seen: { lastReview: null, approvals: { by: [], decision: 'APPROVED' }, merge: { state: 'merged', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }, checks: { state: 'passing', passing: 2, total: 2 } },
      news: [news('reviews', 'sam approved'), news('merge', 'Merged')],
    });
    const face = huddleFace(chat('idle', { pullRequests: [pr(645, 'merged')], watch: merged }), [], SHOWS);
    expect(face).toMatchObject({ word: 'Done', flat: true, news: false, button: undefined });
    expect(face.watches.map(({ kind, tone }) => ({ kind, tone }))).toEqual([
      { kind: 'reviews', tone: 'quiet' },
      { kind: 'merge', tone: 'good' },
      { kind: 'checks', tone: 'good' },
    ]);
  });

  it('shows its review round first, its own or that of the helper that builds', () => {
    const reviewRounds = [{ round: 2, status: 'kept' as const, verdict: 'approve' as const, head: 'a1b2c3d4', reviewer: 'critic', failedBecause: null, started: true, followedUp: false }];
    const shown = (face: ReturnType<typeof huddleFace>) => face.watches.map(({ kind, label, tone }) => ({ kind, label, tone }));
    expect(shown(huddleFace(chat('running', { reviewRounds }), [], SHOWS))).toEqual([{ kind: 'rounds', label: 'R2', tone: 'good' }]);
    expect(shown(huddleFace(chat('running'), [helper('builder', 'idle', { reviewRounds })], SHOWS))).toEqual([{ kind: 'rounds', label: 'R2', tone: 'good' }]);
  });

  it('shows no watch icons with every watch off', () => {
    expect(huddleFace(chat('running'), [], SHOWS).watches).toEqual([]);
  });

  // Its middle row is one line: who builds, its helpers, its watches and its pull request. A watch is never cut off.
  it('keeps its watches’ words while its row has room, and drops them before any helper has to go', () => {
    const seen = { lastReview: { by: 'sam', state: 'COMMENTED', at: AT }, approvals: { by: [], decision: 'REVIEW_REQUIRED' }, merge: null, checks: { state: 'passing', passing: 2, total: 2 } } as unknown as HuddleWatch['seen'];
    const lead = chat('running', { chatKind: 'lead', pullRequests: [pr(648, 'open')], watch: watch({ seen }) });
    const helpers = ['a', 'b', 'c'].map((id) => chat('running', { sessionId: `helper-${id}` }));
    const labels = (face: { watches: readonly { label: string | undefined }[] }) => face.watches.map(({ label }) => label);
    expect(labels(huddleFace(lead, helpers.slice(0, 1), SHOWS))).toEqual(['sam', '2/2']);
    expect(labels(huddleFace(lead, helpers, SHOWS))).toEqual([undefined, undefined]);
    // Beside the chat that builds, its builds mark keeps its hammer alone, and counts as one more icon on the left.
    const builds = huddleFace({ ...lead, chatKind: 'implementer' }, helpers.slice(0, 2), SHOWS);
    expect(builds.buildsWord).toBe(false);
    expect(labels(builds)).toEqual([undefined, undefined]);
  });

  it('fits its middle row by the widths of what is in it', () => {
    const icon = (label: string | undefined) => ({ kind: 'reviews' as const, label, tone: 'quiet' as const, title: '' });
    expect(midRowFits([icon('sam'), icon('2/2')], 1, false, true)).toBe(true);
    expect(midRowFits([icon('sam'), icon('2/2')], 3, false, true)).toBe(false);
    expect(midRowFits([icon('sam'), icon('2/2')], 2, true, true)).toBe(false);
    // A long name is cut at the label's widest, but still takes that room.
    expect(midRowFits([icon('a-very-long-reviewer-name')], 2, false, true)).toBe(true);
    expect(midRowFits([icon('a-very-long-reviewer-name'), icon('2/2')], 2, false, true)).toBe(false);
    // Without words there is nothing to drop.
    expect(midRowFits([icon(undefined), icon(undefined)], 6, true, true)).toBe(true);
  });

  it('keeps the builds mark’s word while no watch is on', () => {
    expect(huddleFace(chat('running', { chatKind: 'implementer' }), [], SHOWS).buildsWord).toBe(true);
  });
});

describe('a helper’s ask on its huddle’s tile', () => {
  it('names the helper who asks by its role, with what it asks, and Answer opens that helper', () => {
    const reviewer = helper('lens', 'waiting', { role: 'reviewer', ask, lastMessage: 'Keep the old order after a reload?' });
    const rolled = huddleAsk(chat('running'), [helper('builder', 'running'), reviewer], SHOWS);
    expect(rolled).toMatchObject({ word: 'Reviewer needs you', dot: true, line: 'Keep the old order after a reload?', button: { kind: 'open', label: 'Answer', prominent: true }, needsYouNow: true });
    expect(rolled?.asker.sessionId).toBe('lens');
  });

  it('calls a design helper its designer, and any other its builder', () => {
    const designer = helper('pen', 'waiting', { roleName: 'Designer', ask, lastMessage: 'Which mock?' });
    expect(huddleAsk(chat('running'), [designer], SHOWS)).toMatchObject({ word: 'Designer needs you', line: 'Which mock?' });
    expect(huddleAsk(chat('running'), [helper('b', 'waiting', { ask, lastMessage: 'Which file?' })], SHOWS)).toMatchObject({ word: 'Builder needs you', line: 'Which file?' });
  });

  it('is none for a chat with no helpers, a crew where no one works, or while the chat itself asks, whose own ask its tile shows', () => {
    expect(huddleAsk(chat('running'), [], SHOWS)).toBeUndefined();
    expect(huddleAsk(chat('hibernated'), [helper('builder', 'hibernated')], SHOWS)).toBeUndefined();
    expect(huddleAsk(chat('waiting', { ask }), [helper('builder', 'waiting', { ask })], SHOWS)).toBeUndefined();
  });

  it('asks Ready to merge with Merge, and New review with Read, from the chat itself and with no dot, standing up in their own colours', () => {
    const merge = huddleAsk(chat('idle', { workCategory: ready, pullRequests: [pr(647)], status: status('Approved. Checks pass.') }), [helper('builder', 'done', { endedAt: AT })], SHOWS);
    expect(merge).toMatchObject({ word: 'Ready to merge', wordKind: 'merge', flat: false, dot: false, line: 'Approved. Checks pass.', button: { kind: 'merge', label: 'Merge' }, needsYouNow: false });
    expect(merge?.asker.sessionId).toBe('chat');
    const review = huddleAsk(chat('running', { watch: watch({ news: [news('reviews', 'sam reviewed')], ask: 'new-review' }) }), [], SHOWS);
    expect(review).toMatchObject({ word: 'New review', wordKind: 'new', flat: false, dot: false, line: 'sam reviewed on #648.', button: { kind: 'read', label: 'Read' } });
  });

  it('says a merged huddle is Done, with its pull request, lying flat', () => {
    const merged = huddleAsk(chat('idle', { pullRequests: [pr(645, 'merged')] }), [helper('builder', 'done', { endedAt: AT })], SHOWS);
    expect(merged).toMatchObject({ word: 'Done', dot: false, flat: true, line: 'Merged as #645.', button: undefined });
  });

  it('keeps its needs-you look off once the helper was seen', () => {
    expect(huddleAsk(chat('running'), [helper('builder', 'waiting', { ask, seen: true })], SHOWS)?.needsYouNow).toBe(false);
  });
});

describe('a crew’s state on its huddle’s tile', () => {
  const EARLIER = '2026-11-14T08:50:00.000Z';
  const LATER = '2026-11-14T08:59:00.000Z';
  const reviewer = (state: AgentState, fields: Partial<Agent> = {}) => helper('lens', state, { role: 'reviewer', reviewOf: 'chat', stateSince: LATER, ...fields });

  it('works while its reviewer does, though its chat is paused, saying who, and speaks for the reviewer', () => {
    const rolled = huddleAsk(chat('hibernated', { status: status('Opened #648.') }), [reviewer('running', { status: status('Reading the diff: 4 of 9 files') })], SHOWS);
    expect(rolled).toMatchObject({ word: 'Reviewer working', wordKind: 'run', dot: false, line: 'Reading the diff: 4 of 9 files', awake: true });
    expect(rolled?.speaker.sessionId).toBe('lens');
  });

  it('counts its workers when more than one works, with the line of the one that started last, by its role', () => {
    const team = [reviewer('running', { status: status('Re-checking the retry logic') })];
    const rolled = huddleAsk(chat('running', { stateSince: EARLIER, status: status('Fixing the two findings') }), team, SHOWS);
    expect(rolled).toMatchObject({ word: '2 working', wordKind: 'run', line: 'Reviewer: Re-checking the retry logic' });
    const builderLast = huddleAsk(chat('running', { stateSince: '2026-11-14T09:00:00.000Z', status: status('Fixing the two findings') }), team, SHOWS);
    expect(builderLast).toMatchObject({ word: '2 working', line: 'Builder: Fixing the two findings' });
    expect(builderLast?.speaker.sessionId).toBe('chat');
  });

  it('names a lead chat that works its lead', () => {
    expect(huddleAsk(chat('running', { chatKind: 'lead' }), [helper('builder', 'idle')], SHOWS)?.word).toBe('Lead working');
  });

  it('is paused only when its whole crew is: the chat’s own word, line and frost', () => {
    expect(huddleAsk(chat('hibernated'), [reviewer('hibernated')], SHOWS)).toBeUndefined();
    expect(huddleFace(chat('hibernated', { status: status('Opened #648.') }), [reviewer('hibernated')], SHOWS)).toMatchObject({ word: 'Paused', line: 'Wake starts it where it left off.', helperAwake: false });
  });

  it('never lends a helper with nothing to say yet its paused chat’s line', () => {
    const fresh = reviewer('running', { status: null });
    const rolled = huddleAsk(chat('hibernated', { status: status('Waiting for review') }), [fresh], SHOWS);
    expect(rolled).toMatchObject({ word: 'Reviewer working', line: 'Just started.' });
    expect(rolled?.speaker.sessionId).toBe('lens');
  });

  it('with two at work, speaks for the last to start that has a line, never crediting the paused chat', () => {
    const said = helper('builder', 'running', { role: 'implementer', stateSince: EARLIER, status: status('A line') });
    const rolled = huddleAsk(chat('hibernated'), [said, reviewer('running', { status: null })], SHOWS);
    expect(rolled).toMatchObject({ word: '2 working', line: 'Builder: A line' });
    expect(rolled?.speaker.sessionId).toBe('builder');
    const neither = huddleAsk(chat('hibernated'), [{ ...said, status: null }, reviewer('running', { status: null })], SHOWS);
    expect(neither).toMatchObject({ word: '2 working', line: 'Reviewer: Just started.' });    const named = huddleAsk(chat('hibernated'), [{ ...said, status: status('Builder is adding the settings') }, reviewer('running', { status: null })], SHOWS);
    expect(named).toMatchObject({ word: '2 working', line: 'Builder is adding the settings' });
  });

  it('is not paused while a helper is live at its prompt: that helper speaks, unfrosted, with its status', () => {
    const designer = helper('designer', 'idle', { roleName: 'designer', ledBy: null, stateSince: LATER, status: status('Three options drawn') });
    const rolled = huddleAsk(chat('hibernated'), [designer], SHOWS);
    expect(rolled).toMatchObject({ word: 'Designer idle', wordKind: 'rest', crew: true, line: 'Three options drawn', awake: true, status: 'done' });
    expect(rolled?.speaker.sessionId).toBe('designer');
    expect(huddleStatus(rolled!, 'paused')).toBe('done');
  });

  it('is paused when its only live helper is a reviewer waiting on the paused chat, as that reviewer’s own status says', () => {
    expect(huddleAsk(chat('hibernated'), [reviewer('idle')], SHOWS)).toBeUndefined();
    expect(huddleFace(chat('hibernated'), [reviewer('idle')], SHOWS)).toMatchObject({ word: 'Paused', helperAwake: false });
  });

  it('keeps its paused chat’s Wake while its crew works', () => {
    expect(huddleAsk(chat('hibernated'), [reviewer('running')], SHOWS)?.button).toMatchObject({ kind: 'wake', label: 'Wake' });
  });

  it('says which helper needs you, with what it asks, and stays awake for it', () => {
    const rolled = huddleAsk(chat('running'), [reviewer('waiting', { ask, lastMessage: 'Two minutes or five?' })], SHOWS);
    expect(rolled).toMatchObject({ word: 'Reviewer needs you', dot: true, line: 'Two minutes or five?', awake: true });
    expect(rolled?.speaker.sessionId).toBe('lens');
  });

  it('keeps a chat alone in its own words', () => {
    expect(huddleFace(chat('running'), [], SHOWS).word).toBe('Working');
  });
});

describe('a huddle’s own ask on a Simplified, Porthole or Shelf tile', () => {
  const mergeChat = chat('idle', { workCategory: ready, pullRequests: [pr(647)], status: status('Approved. Checks pass.') });
  const reviewChat = chat('running', { watch: watch({ news: [news('reviews', 'sam reviewed')], ask: 'new-review' }) });
  const mergedChat = chat('idle', { pullRequests: [pr(645, 'merged')] });
  const own = (agent: Agent) => huddleAsk(agent, [helper('builder', 'done', { endedAt: AT })], SHOWS)!;

  it('never reads as needing the user: Ready to merge, New review and Done take the done mark, in place of the chat’s Needs you', () => {
    expect(calmFace(mergeChat, SHOWS).status).toBe('needs-you');
    expect(huddleStatus(own(mergeChat), 'needs-you')).toBe('done');
    expect(huddleStatus(own(reviewChat), 'working')).toBe('done');
    expect(huddleStatus(own(mergedChat), 'needs-you')).toBe('done');
  });

  it('reads Done once merged, whether its chat sleeps or failed after', () => {
    const asleep = chat('hibernated', { hibernated: { at: AT, by: null, byId: null }, pullRequests: [pr(645, 'merged')] });
    const failed = chat('failed', { notice: 'It crashed.', pullRequests: [pr(645, 'merged')] });
    for (const merged of [asleep, failed]) {
      expect(huddleStatus(own(merged), calmFace(merged, SHOWS).status)).toBe('done');
      expect(huddleGlanceFace(glanceFace(merged, SHOWS), own(merged))).toMatchObject({ status: 'done', state: 'done', level: 0, word: 'Done', line: 'Merged as #645.' });
    }
  });

  it('keeps the chat’s own status, word and button while it only has news, so a working, failed, paused or asking chat still reads so', () => {
    const working = chat('running', { watch: watch({ news: [news('checks', 'checks passed')] }) });
    expect(huddleStatus(own(working), 'working')).toBe('working');
    expect(huddleStatus({ wordKind: 'failed', merged: false }, 'problem')).toBe('problem');
    expect(huddleStatus({ wordKind: 'rest', merged: false }, 'paused')).toBe('paused');
    const asking = chat('idle', { lastMessage: 'Shall I clean up?', watch: watch({ news: [news('checks', 'checks passed')] }) });
    const asked = glanceFace(asking, SHOWS);
    expect(calmFace(asking, SHOWS)).toMatchObject({ status: 'needs-you', action: { label: 'Answer' } });
    expect(huddleStatus(own(asking), 'needs-you')).toBe('needs-you');
    expect(huddleGlanceFace(asked, own(asking))).toMatchObject({ status: 'needs-you', state: asked.state, word: asked.word, action: asked.action });
  });

  it('says Classic’s words on a glance tile, quiet in colour, with the huddle’s line and no action of its own', () => {
    expect(huddleGlanceFace(glanceFace(mergeChat, SHOWS), own(mergeChat))).toMatchObject({ status: 'done', state: 'done', level: 0, word: 'Ready to merge', line: 'Approved. Checks pass.', action: null });
    expect(huddleGlanceFace(glanceFace(reviewChat, SHOWS), own(reviewChat))).toMatchObject({ state: 'done', level: 0, word: 'New review', line: 'sam reviewed on #648.' });
    expect(huddleGlanceFace(glanceFace(mergedChat, SHOWS), own(mergedChat))).toMatchObject({ state: 'done', word: 'Done', line: 'Merged as #645.' });
  });
});

describe('a huddle’s name and about line', () => {
  it('shows the issue’s title as the name of a chat named after its issue alone, and its id alone in the about line', () => {
    expect(huddleHead(chat('running', { name: 'ACME-726', purpose: null, description: '' }))).toEqual({ name: 'Huddles', id: 'ACME-726', about: undefined });
  });

  it('keeps a chat’s own name, its about line its id and what it is for', () => {
    expect(huddleHead(chat('running', { name: 'Retry flow', purpose: null, description: '' }))).toEqual({ name: 'Retry flow', id: 'ACME-726', about: 'Huddles' });
    expect(huddleHead(chat('running', { name: 'ACME-726', purpose: 'Cap the retries', description: '' })).about).toBe('Cap the retries');
  });

  it('with no issue, says nothing its name, taken from its prompt, says already: only what follows the first sentence, or the words its cut-short name stops at', () => {
    const solo = (name: string, description: string) => huddleHead(chat('running', { name, issue: null, purpose: null, description }));
    expect(solo('Fix the login redirect', 'Fix the login redirect')).toEqual({ name: 'Fix the login redirect', id: undefined, about: '' });
    expect(solo('Fix the login redirect', 'Fix the login redirect. It loops on Safari.').about).toBe('It loops on Safari.');
    // A name cut short with an ellipsis says the start of it, and the line goes on from there.
    expect(solo('Move the settings into their own…', 'Move the settings into their own window, with tabs').about).toBe('window, with tabs');
    expect(solo('Fix the login redirect…', 'Fix the login redirect, then the logout one').about).toBe('then the logout one');
    // Only whole words: a name that is part of the line's first word says nothing of it.
    expect(solo('Log', 'Login loops on Safari. Fix it.').about).toBe('Login loops on Safari. Fix it.');
    expect(solo('Move the settings into th…', 'Move the settings into their own window').about).toBe('Move the settings into their own window');
    // Its own words, set since, are its line.
    expect(solo('Fix the login redirect', 'Builds the morning overview').about).toBe('Builds the morning overview');
    expect(solo('Fix the login redirect', '').about).toBeUndefined();
  });
});

describe('a helper’s icon', () => {
  it('is a lens for a reviewer, a pen for design, else a hammer', () => {
    expect(helperIcon(helper('r', 'running', { role: 'reviewer' }), SHOWS).kind).toBe('review');
    expect(helperIcon(helper('r', 'running', { role: 'follow-up-reviewer' }), SHOWS).kind).toBe('review');
    expect(helperIcon(helper('r', 'running', { reviewOf: 'b' }), SHOWS).kind).toBe('review');
    expect(helperIcon(helper('d', 'running', { role: 'custom', roleName: 'UI designer' }), SHOWS).kind).toBe('design');
    expect(helperIcon(helper('b', 'running', { role: 'implementer' }), SHOWS).kind).toBe('build');
    expect(helperIcon(helper('x', 'running'), SHOWS).kind).toBe('build');
  });

  it('asks while it needs the user, rings while it works, ticks once it is done, and sleeps otherwise', () => {
    expect(helperIcon(helper('b', 'waiting', { ask }), SHOWS).state).toBe('you');
    expect(helperIcon(helper('b', 'running'), SHOWS).state).toBe('working');
    expect(helperIcon(helper('b', 'thinking'), SHOWS).state).toBe('working');
    expect(helperIcon(helper('b', 'done', { endedAt: AT }), SHOWS).state).toBe('done');
    expect(helperIcon(helper('b', 'idle', { workFinishedAt: AT }), SHOWS).state).toBe('done');
    expect(helperIcon(helper('b', 'idle'), SHOWS).state).toBe('sleep');
    expect(helperIcon(helper('b', 'hibernated', { hibernated: { at: AT, by: null, byId: null } }), SHOWS).state).toBe('sleep');
    expect(helperIcon(helper('b', 'failed'), SHOWS).state).toBe('failed');
  });

  it('carries its frost: a clock, tick or warning badge for a scheduled, done or exited helper, and a snowflake asleep', () => {
    const clock = galleryAgent('scheduled').schedule;
    expect(helperIcon(helper('b', 'scheduled', { schedule: clock }), SHOWS).frozen).toBe('scheduled');
    expect(helperIcon(helper('b', 'done', { endedAt: AT, schedule: null }), SHOWS).frozen).toBe('done');
    const exited = helperIcon(helper('b', 'failed', { endedAt: AT, exitCode: 1, schedule: null }), SHOWS);
    expect(exited).toMatchObject({ frozen: 'exited', word: 'Exited' });
    expect(helperIcon(helper('b', 'hibernated', { hibernated: { at: AT, by: null, byId: null } }), SHOWS).frozen).toBe('paused');
    expect(helperIcon(helper('b', 'running'), SHOWS).frozen).toBeUndefined();
  });

  it('says who it is and what it is doing', () => {
    expect(helperIcon(helper('Builder', 'running'), SHOWS).title).toBe('Builder: working');
    expect(helperIcon(helper('Reviewer', 'done', { endedAt: AT }), SHOWS).title).toBe('Reviewer: done');
  });

  it('as a card has its name, its state in a word, and its status line under them, else what it is doing', () => {
    expect(helperIcon(helper('Builder', 'running', { status: status('Writing the tests') }), SHOWS)).toMatchObject({ name: 'Builder', word: 'Working', line: 'Writing the tests' });
    expect(helperIcon(helper('Reviewer', 'waiting', { ask, status: null }), SHOWS)).toMatchObject({ word: 'Needs you', line: 'Needs you' });
  });
});

describe('a huddle’s crew on its card’s top edge', () => {
  const icon = (name: string, state: HelperIcon['state'], fields: Partial<HelperIcon> = {}): HelperIcon => {
    const word = { you: 'Needs you', working: 'Working', done: 'Done', failed: 'Failed', sleep: 'Idle' }[state];
    return { sessionId: name, harness: 'claude', kind: 'build', state, title: '', name, word, line: word, ...fields };
  };
  const names = (icons: readonly HelperIcon[]) => icons.map((each) => each.name);

  it('puts who needs you first, then failed, working, idle and done, each state in the helpers’ own order', () => {
    const row = crewRow([icon('a', 'done'), icon('b', 'working'), icon('c', 'sleep'), icon('d', 'you'), icon('e', 'failed'), icon('f', 'working')], 10);
    expect(names([...row.shown, ...row.folded])).toEqual(['d', 'e', 'b', 'f', 'c', 'a']);
  });

  it('draws every robot while they fit its room, and past that one fewer than the room and a "+N" for the rest', () => {
    const three = [icon('a', 'working'), icon('b', 'working'), icon('c', 'working')];
    expect(crewRow(three, 3)).toMatchObject({ folded: [] });
    expect(names(crewRow(three, 3).shown)).toEqual(['a', 'b', 'c']);
    const four = crewRow([...three, icon('d', 'done')], 3);
    expect(names(four.shown)).toEqual(['a', 'b']);
    expect(names(four.folded)).toEqual(['c', 'd']);
  });

  it('turns its "+N" orange only when a helper it holds needs you', () => {
    const helpers = [icon('a', 'working'), icon('b', 'working'), icon('c', 'working'), icon('d', 'done')];
    expect(crewRow(helpers, 3).foldedAsks).toBe(false);
    expect(crewRow([icon('x', 'you'), ...helpers], 3).foldedAsks).toBe(false);
    expect(crewRow([icon('x', 'you'), icon('y', 'you'), icon('z', 'you'), icon('w', 'you')], 3).foldedAsks).toBe(true);
  });

  it('names every helper and its state for a screen reader, in the order it draws them', () => {
    const row = crewRow([icon('Designer', 'done'), icon('Reviewer', 'working'), icon('Builder', 'you'), icon('Docs writer', 'sleep')], 10);
    expect(row.label).toBe('4 helpers: Builder needs you, Reviewer working, Docs writer idle, Designer done');
    expect(crewRow([icon('Builder', 'working')], 10).label).toBe('1 helper: Builder working');
  });

  it('says on hover a helper’s name, state and line, the line only when it says more', () => {
    expect(crewTip(icon('Builder', 'working', { line: 'Adding the watch settings' }))).toBe('Builder · working · Adding the watch settings');
    expect(crewTip(icon('Builder', 'working'))).toBe('Builder · working');
    expect(crewTip(icon('Builder', 'sleep', { word: 'Exited', line: 'Exited' }))).toBe('Builder · exited');
  });

  it('draws a working helper at its kind’s work, and each other state in its own pose', () => {
    expect(crewLook(icon('d', 'working', { kind: 'design' }))).toEqual({ pose: 'writing', prop: 'pencil' });
    expect(crewLook(icon('b', 'working', { kind: 'build' }))).toEqual({ pose: 'running', prop: 'wrench' });
    expect(crewLook(icon('r', 'working', { kind: 'review' }))).toEqual({ pose: 'reading', prop: 'magnifier' });
    expect(crewLook(icon('b', 'you'))).toEqual({ pose: 'waiting' });
    expect(crewLook(icon('b', 'failed'))).toEqual({ pose: 'failed' });
    expect(crewLook(icon('b', 'sleep'))).toEqual({ pose: 'hibernated' });
    expect(crewLook(icon('b', 'done', { kind: 'review' }))).toEqual({ pose: 'done' });
  });

  it('carries each helper’s harness, for its robot’s body', () => {
    expect(helperIcon(helper('c', 'running', { harness: 'codex' }), SHOWS).harness).toBe('codex');
  });
});
