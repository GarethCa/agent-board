import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent, Board } from '@agent-board/daemon/protocol';
import type { MenuAction } from '../ui';
import { boardEntries } from './board-entries';
import { pauseAgentSentences, pauseClockSentence, pausedAgo, pausedBarText, pausedPill, restingOn } from './board-pause';
import { PauseBoardDialog } from './PauseBoardDialog';
import { PausedBar } from './PausedBar';

// The dialog reads the focus as it opens, to give it back on closing; drawn here there is none.
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('HTMLElement', class {});

const board = (extra: Partial<Board> = {}): Board => ({
  kind: 'board',
  id: 'triage',
  name: 'Linear triage',
  icon: null,
  color: '#4f7cff',
  defaultRepo: null,
  defaultFolder: null,
  position: 0,
  pausedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastOpenedAt: null,
  owner: 'install-1',
  muted: false,
  ...extra,
});

const ENDED = '2026-12-03T18:00:00.000Z';
/** An agent as the daemon lists it: a paused one's session has ended, so `endedAt` is set; a live one's is null. */
const agent = (sessionId: string, boardId: string, state: Agent['state']) =>
  ({ sessionId, boardId, state, endedAt: state === 'hibernated' || state === 'done' ? ENDED : null }) as unknown as Agent;
const text = (sentences: { strong: string; rest: string }[]) => sentences.map(({ strong, rest }) => strong + rest).join(' ');
const noop = () => undefined;

describe("Pause board's confirm", () => {
  it('says how many agents pause now, at their turn end, or once you answer, as the mock words it', () => {
    expect(text(pauseAgentSentences({ pausesNow: 4, midTurn: 1, waitingOnYou: 1 }))).toBe(
      '4 agents pause now. 1 is mid-turn and pauses when its turn ends. 1 is waiting on you, so it stays until you answer.',
    );
  });

  it('names them agents in its first sentence, whichever that is, and leaves out a count of none', () => {
    expect(text(pauseAgentSentences({ pausesNow: 0, midTurn: 2, waitingOnYou: 3 }))).toBe(
      '2 agents are mid-turn and pause when their turns end. 3 are waiting on you, so they stay until you answer.',
    );
    expect(text(pauseAgentSentences({ pausesNow: 1, midTurn: 0, waitingOnYou: 0 }))).toBe('1 agent pauses now.');
    expect(text(pauseAgentSentences({ pausesNow: 0, midTurn: 0, waitingOnYou: 0 }))).toBe('No agent is awake on it.');
  });

  it('says how many clocks hold, and nothing when none does', () => {
    expect(pauseClockSentence(2)).toEqual({ strong: '2 clocks hold.', rest: " Their runs show as skipped and don't catch up." });
    expect(pauseClockSentence(1)?.strong).toBe('1 clock holds.');
    expect(pauseClockSentence(0)).toBeUndefined();
  });

  it('asks to pause the board by name, with its counts, its clocks and that a message still wakes an agent', () => {
    const html = renderToStaticMarkup(
      createElement(PauseBoardDialog, { board: board(), onClose: noop, inline: true, preview: { pausesNow: 4, midTurn: 1, waitingOnYou: 1, clocks: 2 } }),
    );
    expect(html).toContain('Pause Linear triage?');
    expect(html).toContain('<strong class="pause-board-count">4 agents</strong> pause now.');
    expect(html).toContain('<strong class="pause-board-count">2 clocks hold.</strong>');
    expect(html).toContain('A message to one of its agents still wakes that agent.');
    expect(html).toContain('Pause board</');
  });
});

describe("a board's ⋯ menu", () => {
  const act = { rename: noop, mute: noop, pause: noop, settings: noop, delete: noop };
  const labels = (shown: Board) => boardEntries(shown, false, act).flatMap((entry) => (typeof entry === 'object' && 'onSelect' in entry ? [entry as MenuAction] : []));

  it('offers Pause board… on a running board, and Resume board on a paused one, both live', () => {
    const running = labels(board()).find((entry) => entry.label === 'Pause board…');
    const paused = labels(board({ pausedAt: '2026-12-03T19:00:00.000Z' })).find((entry) => entry.label === 'Resume board');
    for (const entry of [running, paused]) {
      expect(entry?.onSelect).toBe(act.pause);
      expect(entry?.disabled).toBeUndefined();
    }
    expect(labels(board()).some((entry) => entry.label === 'Resume board')).toBe(false);
  });

  it('offers no pause on a flow board, which has no agents to pause', () => {
    expect(labels(board({ kind: 'flow' })).map((entry) => entry.label)).toEqual(['Rename', 'Mute', 'Board settings…', 'Delete…']);
  });
});

describe("a paused board's bar", () => {
  it("counts the board's own resting agents, not awake or ended ones or another board's", () => {
    const agents = [agent('a', 'triage', 'hibernated'), agent('b', 'triage', 'hibernated'), agent('c', 'triage', 'idle'), agent('d', 'triage', 'done'), agent('e', 'other', 'hibernated')];
    expect(restingOn(agents, 'triage')).toBe(2);
  });

  it('says the board is paused, how many agents rest and how many clocks hold, leaving out a part with none', () => {
    expect(pausedBarText(4, 2)).toBe('Board paused · 4 resting · 2 clocks held');
    expect(pausedBarText(1, 1)).toBe('Board paused · 1 resting · 1 clock held');
    expect(pausedBarText(0, 0)).toBe('Board paused');
  });

  it('offers Resume', () => {
    const html = renderToStaticMarkup(
      createElement(PausedBar, { board: board({ pausedAt: '2026-12-03T19:00:00.000Z' }), agents: [agent('a', 'triage', 'hibernated')], onResume: async () => undefined, clocks: 2 }),
    );
    expect(html).toContain('Board paused · 1 resting · 2 clocks held');
    expect(html).toContain('Resume');
  });
});

describe("the top bar's Paused pill", () => {
  const now = Date.parse('2026-12-05T19:00:00.000Z');

  it('shows only while the board shown is paused', () => {
    expect(pausedPill(undefined, now)).toBeUndefined();
    expect(pausedPill(board(), now)).toBeUndefined();
    expect(pausedPill(board({ pausedAt: '2026-12-03T19:00:00.000Z' }), now)?.label).toBe('Paused');
  });

  it('says in its tooltip how long ago, and what a pause does', () => {
    expect(pausedPill(board({ pausedAt: '2026-12-03T19:00:00.000Z' }), now)?.tooltip).toBe('Paused 2 days ago: its agents rest, its clocks hold');
    expect(pausedPill(board({ pausedAt: '2026-12-05T18:59:40.000Z' }), now)?.tooltip).toBe('Paused just now: its agents rest, its clocks hold');
  });
});

describe('how long ago a board was paused', () => {
  const now = Date.parse('2026-12-05T19:00:00.000Z');
  const ago = (ms: number) => pausedAgo(new Date(now - ms).toISOString(), now);

  it('says minutes, hours, then days, one of each in the singular', () => {
    expect(ago(20_000)).toBe('Paused just now');
    expect(ago(60_000)).toBe('Paused 1 min ago');
    expect(ago(12 * 60_000)).toBe('Paused 12 min ago');
    expect(ago(3 * 3_600_000)).toBe('Paused 3 h ago');
    expect(ago(24 * 3_600_000)).toBe('Paused 1 day ago');
    expect(ago(50 * 3_600_000)).toBe('Paused 2 days ago');
  });

  it('says only Paused for a time that does not parse', () => {
    expect(pausedAgo('soon', now)).toBe('Paused');
  });
});
