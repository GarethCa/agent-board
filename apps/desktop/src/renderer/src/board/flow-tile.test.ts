import { describe, expect, it } from 'vitest';
import { flowMenuRows, flowTile, type FlowTileFacts } from './flow-tile';
import { FLOW_TILE_NOW, flowTileFixture } from './flow-tile-fixtures';

const at = (minutesBefore: number) => new Date(FLOW_TILE_NOW - minutesBefore * 60_000).toISOString();
const tile = (facts: FlowTileFacts) => flowTile(facts, FLOW_TILE_NOW);

describe('flowTile', () => {
  it('runs with nothing held: its counts, a green Running, the last item’s time, and no button', () => {
    const face = tile(flowTileFixture('running'));
    expect(face.state).toBe('running');
    expect(face.name).toBe('Product signals');
    expect(face.counts).toEqual([
      { n: 41, label: 'in today', tone: 'plain' },
      { n: 17, label: 'routed', tone: 'plain' },
      { n: 0, label: 'held', tone: 'quiet' },
      { n: 20, label: 'dropped', tone: 'quiet' },
    ]);
    expect(face.word).toEqual({ text: 'Running', tone: 'ok' });
    expect(face.when).toBe('last item 2 min ago');
    expect(face.button).toBeNull();
  });

  it('holds items for the user: an amber held count and Review N, its only ask', () => {
    const face = tile(flowTileFixture('held'));
    expect(face.state).toBe('held');
    expect(face.counts[2]).toEqual({ n: 4, label: 'held', tone: 'held' });
    expect(face.word).toEqual({ text: 'Running', tone: 'ok' });
    expect(face.when).toBe('2 min ago');
    expect(face.button).toEqual({ kind: 'review', label: 'Review 4' });
  });

  it('shows two source chips and the rest as +N', () => {
    const face = tile(flowTileFixture('held'));
    expect(face.chips.map((chip) => chip.label)).toEqual(['# bugs', '! incident.io']);
    expect(face.chips.every((chip) => !chip.down)).toBe(true);
    expect(face.more).toBe(4);
  });

  it('with a source down: its chip marked, a red word, since when, and Fix…', () => {
    const face = tile(flowTileFixture('down'));
    expect(face.state).toBe('down');
    expect(face.chips[1]).toEqual({ id: 'incident', label: '! incident.io', down: true });
    expect(face.word).toEqual({ text: '1 source down', tone: 'bad' });
    expect(face.when).toBe('since 15:02');
    expect(face.button).toEqual({ kind: 'fix', label: 'Fix…' });
  });

  it('brings a down source past the +N into the chips, so the red chip always shows', () => {
    const facts = flowTileFixture('running');
    const face = tile({ ...facts, down: { github: at(5) } });
    expect(face.chips.map((chip) => chip.label)).toEqual(['# bugs', 'github']);
    expect(face.chips[1]?.down).toBe(true);
    expect(face.more).toBe(4);
  });

  it('counts two sources down, from the first to stop', () => {
    const facts = flowTileFixture('running');
    const face = tile({ ...facts, down: { github: at(5), incident: at(20) } });
    expect(face.word.text).toBe('2 sources down');
    expect(face.when).toBe(`since ${hhmm(at(20))}`);
  });

  it('finds the first to stop by time, whatever the offset its stamp is written in', () => {
    const facts = flowTileFixture('running');
    // 20 minutes ago, written an hour ahead in +01:00, sorts after 5 minutes ago as text.
    const early = new Date(FLOW_TILE_NOW - 20 * 60_000 + 3_600_000).toISOString().replace('Z', '+01:00');
    const face = tile({ ...facts, down: { github: at(5), incident: early } });
    expect(face.when).toBe(`since ${hhmm(at(20))}`);
  });

  it('leaves out a time it cannot read, and with none says no time', () => {
    const facts = flowTileFixture('running');
    expect(tile({ ...facts, down: { github: 'soon', incident: at(20) } }).when).toBe(`since ${hhmm(at(20))}`);
    const blind = tile({ ...facts, down: { incident: 'soon' } });
    expect(blind.word.text).toBe('1 source down');
    expect(blind.when).toBe('');
    expect(blind.calmLine).toMatch(/^incident\.io stopped answering\./);
  });

  it('paused: grey word, what waits, and Resume, whatever is held or down', () => {
    const face = tile({ ...flowTileFixture('paused'), down: { incident: at(5) } });
    expect(face.state).toBe('paused');
    expect(face.word).toEqual({ text: 'Paused', tone: 'idle' });
    expect(face.when).toBe('23 waiting');
    expect(face.button).toEqual({ kind: 'resume', label: 'Resume' });
  });

  it('a draft: no counts, what Claude drafted, not live yet, and Keep', () => {
    const face = tile(flowTileFixture('draft'));
    expect(face.state).toBe('draft');
    expect(face.name).toBe('Bugs and incidents');
    expect(face.counts).toEqual([]);
    expect(face.chips.map((chip) => chip.label)).toEqual(['# bugs', '! incident.io']);
    expect(face.more).toBe(0);
    expect(face.draftLine).toBe("Claude's draft from your words: 2 sources, 9 steps. Test-fire it on yesterday's 38 items before it goes live.");
    expect(face.word).toEqual({ text: 'Draft', tone: 'work' });
    expect(face.when).toBe('not live yet');
    expect(face.button).toEqual({ kind: 'keep', label: 'Keep' });
  });

  it('says so when no item has come in yet, and "just now" under a minute', () => {
    expect(tile({ ...flowTileFixture('running'), lastItemAt: null }).when).toBe('no items yet');
    expect(tile({ ...flowTileFixture('running'), lastItemAt: at(0.2) }).when).toBe('last item just now');
  });

  it('reads with no counts yet as zeros', () => {
    const face = tile({ ...flowTileFixture('running'), counts: null });
    expect(face.counts.map((count) => count.n)).toEqual([0, 0, 0, 0]);
  });
});

describe('the Simplified line', () => {
  it('leads with its time, then today’s counts', () => {
    expect(tile(flowTileFixture('held')).calmLine).toBe('2 min ago · 41 in today, 17 routed, 20 dropped.');
  });

  it('names the source that stopped, and how many are fine', () => {
    expect(tile(flowTileFixture('down')).calmLine).toBe('since 15:02 · incident.io stopped answering. The other 5 sources are fine.');
  });

  it('paused and draft say what waits', () => {
    expect(tile(flowTileFixture('paused')).calmLine).toBe('23 waiting · Nothing moves on until you resume it.');
    expect(tile(flowTileFixture('draft')).calmLine).toBe("not live yet · Claude's draft from your words: 2 sources, 9 steps.");
  });

  it('its bar is this hour’s ticket cap used', () => {
    expect(tile(flowTileFixture('held')).capUsed).toBe(66);
    expect(tile({ ...flowTileFixture('held'), ticketsThisHour: { used: 5, cap: 3 } }).capUsed).toBe(100);
    expect(tile({ ...flowTileFixture('held'), ticketsThisHour: undefined }).capUsed).toBeUndefined();
  });
});

describe('flowMenuRows', () => {
  it('is the ⋯ menu as drawn: Open, the whole-flow switch, then the rest, Delete last', () => {
    expect(flowMenuRows('running').map((row) => (row === 'separator' ? '—' : row.label))).toEqual([
      'Open',
      'Show the whole flow',
      '—',
      'Ask Claude about this flow',
      'Test-fire…',
      'Pause flow',
      '—',
      'Rename',
      'Settings',
      'Copy',
      '—',
      'Delete flow…',
    ]);
  });

  it('offers Resume flow on a paused flow, and no pause on a draft', () => {
    const labels = (state: Parameters<typeof flowMenuRows>[0]) => flowMenuRows(state).flatMap((row) => (row === 'separator' ? [] : [row.label]));
    expect(labels('paused')).toContain('Resume flow');
    expect(labels('draft')).not.toContain('Pause flow');
  });
});

function hhmm(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
