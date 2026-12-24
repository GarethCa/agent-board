// What a huddle says, from one huddle chat and the helpers it holds (`Agent.huddleChat`, `Agent.huddle`): its issue and its
// title, one line of what is true now, its helpers as icons, what it watches, and a state word with at most one button,
// which its opened tile and its board draw; and a helper's ask, which its chat's agent tile shows at rest. Pure, so the
// rules are unit-tested.
import { chatBuilds } from '@agent-board/daemon/huddles';
import { humanStatus, type HumanStatus } from '@agent-board/daemon/human-status';
import type { AgentProp, CharacterPose } from '@agent-board/daemon/character';
import { needsYouKind, needsYouNow, shortIssueId, statusLine, type Agent, type Harness, type KeptReviewRound, type LinkedIssue, type NeedsYouShows, type PullRequest } from '@agent-board/daemon/protocol';
import { agentPill, TILE_STATE_LABELS } from '../states';
import { FLAT_STATES, tileAbout, tileButton, tileNow, tileState, tileWord, type TileButton, type TileState } from './tile-headline';
import { roundsIcon, watchIcons, watchLine, type WatchIcon } from './huddle-watch-view';
import { asleep, frozenKind, type FrozenKind } from './paused';

/** The one thing a huddle asks for, most urgent first: the first that holds is the one it shows. */
export const HUDDLE_ASK_KINDS = ['needs-you', 'ready-to-merge', 'new-review', 'working'] as const;
export type HuddleAskKind = (typeof HUDDLE_ASK_KINDS)[number];

/** What decides a huddle's ask. */
export interface HuddleAskFacts {
  /** Its chat, or one of its helpers, needs the user. */
  needsYou: boolean;
  /** Its pull request is open with its checks passing, and its chat says the work is ready. */
  readyToMerge: boolean;
  /** A review it watches has landed and not been read. */
  newReview: boolean;
}

/** Its one ask: Needs you, then Ready to merge, then New review, else Working. */
export function huddleAskKind({ needsYou, readyToMerge, newReview }: HuddleAskFacts): HuddleAskKind {
  if (needsYou) return 'needs-you';
  if (readyToMerge) return 'ready-to-merge';
  if (newReview) return 'new-review';
  return 'working';
}

/** A helper's icon: a pen for design, a hammer for building, a lens for review. */
export type HelperKind = 'design' | 'build' | 'review';

/** How a helper's icon is drawn: asking the user, ringed while it works, ticked once done, failed, or asleep. */
export type HelperState = 'you' | 'working' | 'done' | 'failed' | 'sleep';

export interface HelperIcon {
  sessionId: string;
  /** Its harness, for its robot's body on the card's top edge. */
  harness: Harness;
  kind: HelperKind;
  state: HelperState;
  /** Its name and its state in words, for its tooltip and its label. */
  title: string;
  /** Its name, for its card in the terminal view's strip or the opened card's column. */
  name: string;
  /** Its state in a word, for its card. */
  word: string;
  /** The line under its name on its card: its status line, else its state. */
  line: string;
  /** How it is frozen, for the badge on its icon: a snowflake, a clock, a tick or a warning. Undefined while it is live. */
  frozen?: FrozenKind;
}

const HELPER_WORDS: Record<HelperState, string> = { you: 'needs you', working: 'working', done: 'done', failed: 'failed', sleep: 'idle' };
const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Its state on a tile, read through the pill its own tile would draw. */
const stateOf = (agent: Agent, shows: NeedsYouShows): TileState => tileState(agent, shows, agentPill(agent, shows, TILE_STATE_LABELS).state);

function helperKind(agent: Pick<Agent, 'role' | 'roleName' | 'reviewOf'>): HelperKind {
  if (agent.reviewOf !== null || agent.role === 'reviewer' || agent.role === 'follow-up-reviewer') return 'review';
  if (agent.roleName !== null && /design/i.test(agent.roleName)) return 'design';
  return 'build';
}

const HELPER_STATES: Record<TileState, HelperState> = { 'needs-you': 'you', thinking: 'working', done: 'done', failed: 'failed', waiting: 'sleep', idle: 'sleep', paused: 'sleep' };

/** A helper as its huddle draws it. */
export function helperIcon(agent: Agent, shows: NeedsYouShows): HelperIcon {
  const tile = stateOf(agent, shows);
  const state = HELPER_STATES[tile];
  const frozen = frozenKind(agent, shows);
  // Exited on an error, or its clock waking it, its word says so: Exited, Scheduled.
  const word = frozen === 'exited' || frozen === 'scheduled' ? tileWord(agent, tile) : capitalised(HELPER_WORDS[state]);
  return {
    sessionId: agent.sessionId,
    harness: agent.harness,
    kind: helperKind(agent),
    state,
    title: `${agent.name}: ${HELPER_WORDS[state]}`,
    name: agent.name,
    word,
    line: agent.status === null ? word : statusLine(agent.status),
    ...(frozen === undefined ? {} : { frozen }),
  };
}

/** A huddle's crew on its card's top edge: the robots it draws, the helpers its "+N" holds, and what a screen reader hears. */
export interface CrewRow {
  shown: HelperIcon[];
  folded: HelperIcon[];
  /** A helper the "+N" holds needs the user: the "+N" turns orange. */
  foldedAsks: boolean;
  /** Every helper and its state, in the order the row draws them: "2 helpers: Builder needs you, Reviewer working". */
  label: string;
}

/** The order the crew draws its helpers in: who needs the user first, the finished last. */
const CREW_ORDER: readonly HelperState[] = ['you', 'failed', 'working', 'sleep', 'done'];

/** A helper's state in a lower-case word, as its robot's tooltip and the row's label say it: "needs you", "exited". */
const crewWord = (icon: HelperIcon) => icon.word.toLowerCase();

/**
 * Its helpers as a huddle's card perches them on its top edge: sorted by state (each state in the helpers' own order),
 * every one while they fit in `room` places; past that, `room - 1` robots and a "+N" holding the rest.
 */
export function crewRow(icons: readonly HelperIcon[], room: number): CrewRow {
  const sorted = [...icons].sort((a, b) => CREW_ORDER.indexOf(a.state) - CREW_ORDER.indexOf(b.state));
  const shown = sorted.length <= room ? sorted : sorted.slice(0, Math.max(room - 1, 0));
  const folded = sorted.slice(shown.length);
  const count = `${sorted.length} helper${sorted.length === 1 ? '' : 's'}`;
  return {
    shown,
    folded,
    foldedAsks: folded.some((each) => each.state === 'you'),
    label: `${count}: ${sorted.map((each) => `${each.name} ${crewWord(each)}`).join(', ')}`,
  };
}

/** A helper's robot's tooltip: "Builder · working · Adding the watch settings", the line only when it says more. */
export function crewTip(icon: HelperIcon): string {
  return [icon.name, crewWord(icon), ...(icon.line === icon.word ? [] : [icon.line])].join(' · ');
}

/** What a working helper's robot does, by its kind: a designer writes, a builder works with a wrench, a reviewer reads. */
const WORKING_LOOKS: Record<HelperKind, { pose: CharacterPose; prop: AgentProp }> = {
  design: { pose: 'writing', prop: 'pencil' },
  build: { pose: 'running', prop: 'wrench' },
  review: { pose: 'reading', prop: 'magnifier' },
};

const RESTING_POSES: Record<Exclude<HelperState, 'working'>, CharacterPose> = { you: 'waiting', failed: 'failed', sleep: 'hibernated', done: 'done' };

/** A helper's robot on the card's top edge: its pose, and a prop while it works. */
export function crewLook(icon: HelperIcon): { pose: CharacterPose; prop?: AgentProp } {
  return icon.state === 'working' ? WORKING_LOOKS[icon.kind] : { pose: RESTING_POSES[icon.state] };
}

/**
 * The huddle's one button: Answer or Open what needs the user, Merge (which opens the pull request), Wake, or Read,
 * which marks its watches' news read.
 */
export interface HuddleButton {
  kind: 'open' | 'merge' | 'wake' | 'read';
  label: string;
  prominent: boolean;
  /** Shown only while the tile is hovered or holds the focus: its helper's Wake now, as its clock wakes it anyway. */
  onHover?: true;
}

/** How its state word is drawn: by its dot's colour. */
export type HuddleWordKind = 'you' | 'merge' | 'new' | 'run' | 'failed' | 'rest';

export interface HuddleFace {
  /** Its issue's short id, when its chat has one. */
  ticketId: string | undefined;
  /** Its issue's title, else its chat's name. */
  title: string;
  /** Whether a rename shows: only with no issue, as the title is the issue's otherwise. */
  renames: boolean;
  /** What is true now, in one line; undefined when there is nothing to say. */
  line: string | undefined;
  /** Its line is its watches' news, which its chat was not told: Read marks it read. */
  news: boolean;
  ask: HuddleAskKind;
  word: string;
  wordKind: HuddleWordKind;
  /** It lies flat, with no shadow: merged, or nothing works and nothing asks. */
  flat: boolean;
  button: HuddleButton | undefined;
  /** Who needs the user: the chat first, else the first helper that does; the chat when none does. */
  asker: Agent;
  /**
   * Whose line it shows and whose robot its window draws: who asks, else the member that started working last (one with a
   * line first), else a live helper while its chat sleeps, else the chat.
   */
  speaker: Agent;
  /** Its speaker's state. */
  speakerState: TileState;
  /** Its word and line are its crew's, not its chat's: someone works, or a live helper speaks for its sleeping chat. */
  crewWord: boolean;
  /** A helper needs the user, or is live (not paused, scheduled or ended): its card reads live, unfrosted, however its chat rests. */
  helperAwake: boolean;
  /** Its chat or a helper needs the user and has not been seen: the tile's usual needs-you look. */
  needsYouNow: boolean;
  helpers: HelperIcon[];
  /** Its watches that are on, as icons: none until the user turns one on. Beside the chat that builds, none has a word. */
  watches: WatchIcon[];
  /** Whether its builds mark (its chat builds) says "builds": only while no watch shares its row, else its hammer alone. */
  buildsWord: boolean;
  /** Its pull request: the first open one of its chat's, then its helpers'; else the one that merged. */
  pr: PullRequest | undefined;
  merged: boolean;
}

const WORD_KINDS: Record<HuddleAskKind, HuddleWordKind> = { 'needs-you': 'you', 'ready-to-merge': 'merge', 'new-review': 'new', working: 'run' };
const ASK_WORDS: Record<Exclude<HuddleAskKind, 'working'>, string> = { 'needs-you': 'Needs you', 'ready-to-merge': 'Ready to merge', 'new-review': 'New review' };

/** Its chat's pull requests first, then its helpers', in order. */
export function huddlePr(team: readonly Pick<Agent, 'pullRequests'>[]): PullRequest | undefined {
  const all = team.flatMap((agent) => agent.pullRequests);
  return all.find((pr) => pr.state === 'open' || pr.state === 'draft') ?? all.find((pr) => pr.state === 'merged');
}

/** The review rounds of the huddle's branch: its chat's, or a helper's where the chat leads and doesn't build. */
export const huddleRounds = (team: readonly Pick<Agent, 'reviewRounds'>[]): readonly KeptReviewRound[] => team.find((agent) => agent.reviewRounds !== undefined)?.reviewRounds ?? [];

/** Whether its chat says the work is ready: it set Ready for review, or said it finished. */
const chatSaysReady = (chat: Pick<Agent, 'workCategory' | 'workFinishedAt'>): boolean => chat.workCategory?.category === 'ready-for-review' || chat.workFinishedAt !== null;

/**
 * The huddle's face, from its chat and its helpers (in the order their icons go). A helper's question rolls up into
 * the huddle, as its permission prompts do; a helper's finished turn is its chat's to handle, as `needsYouKind` says.
 */
export function huddleFace(chat: Agent, helpers: readonly Agent[], shows: NeedsYouShows, { simplified = false }: { simplified?: boolean } = {}): HuddleFace {
  const chatState = stateOf(chat, shows);
  const helperStates = helpers.map((helper) => stateOf(helper, shows));
  const icons = helpers.map((helper) => helperIcon(helper, shows));
  const asking = chatState === 'needs-you' ? chat : helpers.find((_, index) => helperStates[index] === 'needs-you');
  // A crew's word names who: "Reviewer working", "2 working", "Reviewer needs you". A chat alone keeps its own words.
  const crew = helpers.length > 0;
  const members = [chat, ...helpers];
  const states = [chatState, ...helperStates];
  const stateOfMember = (member: Agent) => states[members.indexOf(member)]!;
  const workers = members.filter((member) => stateOfMember(member) === 'thinking');
  const working = workers.length > 0;
  // Of its workers, the last to start that says what it is on (a helper just started has no line yet), else the last.
  const latest = lastToStart(workers.filter((member) => member.status !== null)) ?? lastToStart(workers);
  // A helper live but at rest (at its prompt, or waiting on others) while its chat sleeps: the crew isn't all paused.
  const stirring = crew && !working && asking === undefined && chatState === 'paused' ? lastToStart(helpers.filter((helper) => helperLive(helper, chat, shows))) : undefined;
  const pr = huddlePr([chat, ...helpers]);
  const merged = pr?.state === 'merged';
  const readyToMerge = !working && !merged && pr?.state === 'open' && (pr.checks === 'passing' || pr.checks === 'none') && chatSaysReady(chat);
  const watched = watchLine(chat.watch);
  const ask = huddleAskKind({ needsYou: asking !== undefined, readyToMerge, newReview: watched?.review === true });
  const asker = asking ?? chat;
  // Merged, Ready to merge or New review, the chat speaks for the huddle.
  const speaker = asking ?? (crew && ask === 'working' && !merged ? (latest ?? stirring) : undefined) ?? chat;
  const speakerState = stateOfMember(speaker);
  // Its crew's word stands for the chat's: someone works, or a live helper speaks for its sleeping chat.
  const crewWord = crew && ask === 'working' && !merged && (working || speaker !== chat);
  // A new review is the ask itself; quieter news (merge, checks) is the line only while the huddle asks for nothing else.
  const news = watched !== undefined && (ask === 'new-review' || (ask === 'working' && !merged));
  const flat = ask === 'working' && (merged || (!working && FLAT_STATES.has(speakerState)));
  const button = huddleButton(ask, asker, chatState, merged, shows);
  // Blue only while the tile offers Read: once merged, or while something else asks, its watches keep their own colour.
  // Its middle row is one line: the watches' words show only where the row has room for them beside its helpers, who
  // builds and its pull request; the builds mark keeps its word only with no watches on.
  // Simplified hides its grey watches, so only what has something to say shows.
  // Its review round comes first, and keeps its number: that is all it says.
  const round = roundsIcon(huddleRounds([chat, ...helpers]));
  const withRound = (watched: WatchIcon[]) => (round === undefined ? watched : [round, ...watched]);
  const labelled = withRound(watchIcons(chat.watch, news, { quiet: !simplified }));
  const watches = midRowFits(labelled, icons.length, chatBuilds(chat), pr !== undefined) ? labelled : withRound(watchIcons(chat.watch, news, { room: false, quiet: !simplified }));
  return {
    ticketId: chat.issue === null ? undefined : shortIssueId(chat.issue),
    title: chat.issue?.title ?? chat.name,
    renames: chat.issue === null,
    line: news ? watched.text : huddleLine(chat, ask, speaker, speakerState, workers.length, merged ? pr : undefined),
    news,
    ask,
    word: ask === 'needs-you' && asker !== chat ? `${memberRole(asker, chat)} needs you` : ask !== 'working' ? ASK_WORDS[ask] : merged ? 'Done' : !working ? (speaker === chat ? tileWord(chat, chatState) : `${memberRole(speaker, chat)} ${tileWord(speaker, speakerState).toLowerCase()}`) : !crew ? 'Working' : workers.length > 1 ? `${workers.length} working` : `${memberRole(speaker, chat)} working`,
    wordKind: ask !== 'working' ? WORD_KINDS[ask] : working ? 'run' : speakerState === 'failed' ? 'failed' : 'rest',
    flat,
    button: ask === 'new-review' ? { kind: 'read', label: 'Read', prominent: true } : (button ?? (news ? { kind: 'read', label: 'Read', prominent: false } : undefined)),
    asker,
    speaker,
    speakerState,
    crewWord,
    helperAwake: helpers.some((helper, index) => helperStates[index] === 'needs-you' || helperLive(helper, chat, shows)),
    needsYouNow: [chat, ...helpers].some((agent) => needsYouNow(agent, shows)),
    helpers: icons,
    watches,
    buildsWord: watches.length === 0,
    pr,
    merged,
  };
}

/**
 * Widths in its middle row, in px, from the tokens (`--size-tag`, the gaps, the pill paddings) and the card at rest's
 * width less its padding: an estimate, on the safe side, of whether the watches' words fit beside the rest.
 */
const MID_ROW = { width: 220, group: 8, helper: 22, helperGap: 4, builds: 22, pr: 60, watchGap: 4, watch: 22, labelGap: 2, labelChar: 6.5, label: 72 } as const;

/** Whether its middle row holds its watches with their words, its helpers, who builds and its pull request on one line. */
export function midRowFits(watches: readonly WatchIcon[], helpers: number, builds: boolean, pr: boolean): boolean {
  if (watches.every((icon) => icon.label === undefined)) return true;
  const left = (builds ? 1 : 0) + helpers;
  const groups = [left > 0, watches.length > 0, pr].filter(Boolean).length;
  const width =
    (builds ? MID_ROW.builds : 0) +
    helpers * MID_ROW.helper +
    Math.max(0, left - 1) * MID_ROW.helperGap +
    watches.reduce((sum, icon) => sum + MID_ROW.watch + (icon.label === undefined ? 0 : MID_ROW.labelGap + Math.min(MID_ROW.label, icon.label.length * MID_ROW.labelChar)), 0) +
    Math.max(0, watches.length - 1) * MID_ROW.watchGap +
    (pr ? MID_ROW.pr : 0) +
    Math.max(0, groups - 1) * MID_ROW.group;
  return width <= MID_ROW.width;
}

/**
 * Its one line: what its asker asks (its word says who); that it merged; else what its speaker (the member that started
 * working last) is on, by its role when its word only counts them ("Reviewer: re-checking the retry logic"); else what its
 * chat says is true now.
 */
function huddleLine(chat: Agent, ask: HuddleAskKind, speaker: Agent, speakerState: TileState, workers: number, merged: PullRequest | undefined): string | undefined {
  if (ask === 'needs-you') return tileNow(speaker, 'needs-you');
  if (merged !== undefined) return `Merged as #${merged.number}.`;
  // A helper with nothing to say yet never borrows its chat's line.
  const line = tileNow(speaker, speakerState) ?? (speaker === chat ? undefined : JUST_STARTED);
  // More than one at work: the speaker is one of them, named.
  if (workers < 2 || line === undefined) return line;
  // A line that already starts with who says it ("Builder is adding…") needs no prefix.
  const role = memberRole(speaker, chat);
  return line.toLowerCase().startsWith(role.toLowerCase()) ? line : `${role}: ${line}`;
}

/**
 * Whether a helper of `chat`'s is live: neither frozen (paused, scheduled, ended) nor Paused by its status, as a reviewer
 * at its prompt is while the chat it reviews sleeps.
 */
export function helperLive(helper: Agent, chat: Agent, shows: NeedsYouShows): boolean {
  return frozenKind(helper, shows) === undefined && helperStatus(helper, chat, shows) !== 'paused';
}

/** A helper's status, as the Simplified design reads it: a reviewer's by the chat it reviews. */
function helperStatus(helper: Agent, chat: Agent, shows: NeedsYouShows): HumanStatus {
  return humanStatus(helper, shows, helper.reviewOf === chat.sessionId ? chat : null).status;
}

/** A helper's line before it has said or set anything. */
const JUST_STARTED = 'Just started.';

/** The one of `agents` that came to its state last (the first on a tie), or undefined for none. */
function lastToStart(agents: readonly Agent[]): Agent | undefined {
  return agents.reduce<Agent | undefined>((last, each) => (last === undefined || Date.parse(each.stateSince) > Date.parse(last.stateSince) ? each : last), undefined);
}

/** A helper by its role on its huddle, in a word, as its huddle names it. */
const HELPER_ROLES: Record<HelperKind, string> = { design: 'designer', build: 'builder', review: 'reviewer' };

/** A member of a huddle by its role, capitalised: a helper's, else the chat's own (Builder when it builds, else Lead). */
function memberRole(member: Agent, chat: Agent): string {
  return capitalised(member === chat ? (chatBuilds(chat) ? 'builder' : 'lead') : HELPER_ROLES[helperKind(member)]);
}

export interface HuddleAsk {
  /** Who asks: a helper the chat holds, or the chat itself for its watches' news and its merge. */
  asker: Agent;
  /** Its state in a word: who needs you ("Reviewer needs you"), Ready to merge, New review, who works ("Reviewer working", "2 working"), or the chat's own while it only has news. */
  word: string;
  /** How its word is drawn: Ready to merge and New review take their own colours. */
  wordKind: HuddleWordKind;
  /** A helper asks: the word has a dot before it. */
  dot: boolean;
  /** It lies flat, with no shadow: only while it asks for nothing (its news alone, once merged). */
  flat: boolean;
  /** What its asker asks, as its word says who; what its speaker is on; or the news. */
  line: string | undefined;
  button: HuddleButton | undefined;
  /** Its pull request and the agent whose branch it is, which Merge opens. */
  pullRequest: { owner: Agent; pr: PullRequest } | undefined;
  /** A helper asks and has not been seen: the tile's needs-you look. */
  needsYouNow: boolean;
  /** Its pull request merged: Done, whatever its chat does now. */
  merged: boolean;
  /** Whose line it shows and whose robot the tile draws: who asks, else the member that started working last, else a live helper while its chat sleeps, else the chat. */
  speaker: Agent;
  /** Its speaker's state, which the tile's pill and robot take. */
  speakerState: TileState;
  /** Its word and line are its crew's: someone works ("Reviewer working"), or a live helper speaks for its sleeping chat ("Reviewer idle"). */
  crew: boolean;
  /** Its speaker's status when a live helper speaks for its sleeping chat, which the Simplified, Porthole and Shelf tiles take. */
  status: HumanStatus | undefined;
  /** A helper needs the user or is live: the tile reads live, unfrosted, however its chat rests. */
  awake: boolean;
}

/**
 * What a huddle's chat's tile asks beyond the chat's own state, as its helpers have no tiles: the first helper that
 * needs the user, else its merge, a new review, its watches' news, that it merged, or who of its crew works. Undefined
 * while the chat itself needs the user (its tile shows its own ask then), or there is nothing more to say: a chat with no
 * helpers, or a crew where no one works and no live helper speaks for a sleeping chat (the chat's own word then).
 */
export function huddleAsk(chat: Agent, helpers: readonly Agent[], shows: NeedsYouShows): HuddleAsk | undefined {
  if (stateOf(chat, shows) === 'needs-you') return undefined;
  const face = huddleFace(chat, helpers, shows);
  const owner = face.pr === undefined ? undefined : [chat, ...helpers].find((each) => each.pullRequests.includes(face.pr!));
  const pullRequest = owner === undefined ? undefined : { owner, pr: face.pr! };
  const said = { word: face.word, wordKind: face.wordKind, flat: face.flat, line: face.line, button: face.button, pullRequest, merged: face.merged, speaker: face.speaker, speakerState: face.speakerState, crew: face.crewWord, status: undefined, awake: face.helperAwake };
  if (face.ask === 'needs-you' && face.asker !== chat) return { ...said, asker: face.asker, dot: true, needsYouNow: needsYouNow(face.asker, shows) };
  if (face.ask === 'working' && !face.news && !face.merged && !face.crewWord) return undefined;
  // A live helper speaking for its sleeping chat lends the tile its status too.
  const status = face.crewWord && face.wordKind !== 'run' ? helperStatus(face.speaker, chat, shows) : undefined;
  return { ...said, asker: chat, dot: false, needsYouNow: false, status };
}

/** Ready to merge, New review or merged: the huddle's own ask that a Simplified, Porthole or Shelf tile shows in Classic's word. */
export function huddleSaysDone(own: Pick<HuddleAsk, 'wordKind' | 'merged'>): boolean {
  return own.merged || own.wordKind === 'merge' || own.wordKind === 'new';
}

/**
 * The status a Simplified, Porthole or Shelf tile shows for its huddle's own ask (`huddleAsk` with no dot), from the
 * chat's own: Ready to merge, New review and a merged Done take the done mark, never Needs you, a paused chat or a failed
 * one, so the tile asks only with its word and its button. News alone keeps the chat's own status, Needs you included,
 * save that a working chat reads working.
 */
export function huddleStatus(own: Pick<HuddleAsk, 'wordKind' | 'merged'> & Partial<Pick<HuddleAsk, 'status'>>, status: HumanStatus): HumanStatus {
  if (huddleSaysDone(own)) return 'done';
  if (own.wordKind === 'run') return 'working';
  if (own.wordKind === 'failed') return 'problem';
  return own.status ?? status;
}

/** Words alone, in lower case: what a name and the line it came from have in common however each is cut. */
const bareWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * An about line under `name`: as it is, unless its first words are the name's words (a name taken from its prompt). Then
 * it is what follows the words a name cut short with "…" stops at, or what follows the first sentence of a whole name;
 * '' with nothing after either.
 */
function pastName(name: string, about: string): string {
  const cut = name.endsWith('…');
  const said = bareWords(cut ? name.slice(0, -1) : name);
  const line = bareWords(about);
  if (said === '' || (line !== said && !line.startsWith(`${said} `))) return about;
  if (cut) {
    const last = [...about.matchAll(/[\p{L}\p{N}]+/gu)][said.split(' ').length - 1]!;
    return about.slice(last.index + last[0].length).replace(/^[\s,;:.!?–—-]+/u, '').trim();
  }
  const sentence = /^.*?[.!?](?:\s+|$)/.exec(about);
  return sentence === null ? '' : about.slice(sentence[0].length).trim();
}

/** Whether a name is its issue's id and nothing more, so the id needn't be said beside it. */
export function namedAsIssue(name: string, issue: LinkedIssue): boolean {
  return name === issue.id || name === shortIssueId(issue);
}

/**
 * A huddle's chat's name and about line on its tile. Its issue's id leads the about line; a chat named after its issue
 * alone shows the issue's title as its name instead, so neither says the same thing twice. With no issue, a line that
 * starts with its name (taken from its prompt) says only what follows.
 */
export function huddleHead(chat: Pick<Agent, 'name' | 'issue' | 'purpose' | 'description'>): { name: string; id: string | undefined; about: string | undefined } {
  if (chat.issue === null) {
    const about = tileAbout(chat);
    return { name: chat.name, id: undefined, about: about === undefined ? undefined : pastName(chat.name, about) };
  }
  const id = shortIssueId(chat.issue);
  const bare = namedAsIssue(chat.name, chat.issue);
  return { name: bare ? chat.issue.title : chat.name, id, about: tileAbout(bare ? { ...chat, issue: null } : chat) };
}

/** Whether it puts a question or a permission prompt to the user, which its one button answers. */
function asks(agent: Agent, shows: NeedsYouShows): boolean {
  const kind = needsYouKind(agent, shows);
  return kind === 'asks' || kind === 'permission';
}

function huddleButton(ask: HuddleAskKind, asker: Agent, chatState: TileState, merged: boolean, shows: NeedsYouShows): HuddleButton | undefined {
  if (ask === 'ready-to-merge') return { kind: 'merge', label: 'Merge', prominent: true };
  if (ask === 'needs-you') {
    // Paused or stopped by a restart, Wake carries on its conversation.
    if (asleep(asker)) return { kind: 'wake', label: 'Wake', prominent: true };
    return { kind: 'open', label: asks(asker, shows) ? 'Answer' : 'Open', prominent: true };
  }
  if (merged) return undefined;
  const own = tileButton(asker, chatState);
  // A done chat's Review is the Classic tile's; the huddle's pull request is on its watch row.
  return own !== undefined && notReview(own) ? own : undefined;
}

const notReview = (button: TileButton): button is TileButton & { kind: HuddleButton['kind'] } => button.kind !== 'review';
