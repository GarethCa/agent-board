import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { FlowLane } from './flow-board-layout';
import { lineKey } from './flow-board-paths';
import { TrailView, type TrailViewProps } from './TrailSheet';

const lanes = [{ flowId: 'f', lines: [{ id: 'a', from: 'in', to: 'check', answer: null }] }] as unknown as FlowLane[];
const trail = {
  item: { id: 'i', title: 'Fix drag snap', from: 'Linear' },
  steps: [{ seq: 1, nodeId: 'in', name: 'Linear', kind: 'source', answer: null, reason: 'came in', at: '2026-01-05T09:12:03.000Z', ms: 1, cost: null }],
  made: [{ kind: 'huddle', ref: 'agent-1' }],
} as unknown as NonNullable<TrailViewProps['trail']>;
const props: TrailViewProps = { scope: 'a', flowId: 'f', lanes, drafts: [], hasAgent: () => true, onOpenHuddle: () => undefined, onClose: () => undefined, trail, problem: undefined, replayed: undefined, replaying: false, onReplay: () => undefined, onCopy: () => undefined };
const drawn = (over: Partial<TrailViewProps> = {}) => renderToStaticMarkup(createElement(TrailView, { ...props, ...over }));
const lit = lineKey('f', 'in', null);

describe('the trail of an item', () => {
  it('lights its path and dims the rest once it is read', () => {
    const html = drawn();
    expect(html).toContain('<style>');
    expect(html).toContain(lit);
    expect(html).toContain('Came in');
  });

  it('dims nothing while it is read, when it cannot be, or in a flow the board does not draw', () => {
    expect(drawn({ trail: undefined })).not.toContain('<style>');
    expect(drawn({ lanes: [] })).not.toContain('<style>');
    const failed = drawn({ trail: undefined, problem: 'no such item' });
    expect(failed).not.toContain('<style>');
    expect(failed).toContain('Could not read the trail: no such item');
    expect(failed).toContain('aria-label="Close the trail"');
  });

  it('does nothing when the huddle cannot be opened', () => {
    const opened: string[] = [];
    const view = TrailView({ ...props, hasAgent: () => false, onOpenHuddle: (id) => opened.push(id) });
    (find(view, (shown) => shown.children === 'Open huddle')!.onClick as () => void)();
    expect(opened).toEqual([]);
  });

  it('marks a step that could not decide, and says where an item still on its way is', () => {
    const [source] = trail.steps;
    const steps = [{ ...source!, seq: 2, kind: 'quickAgent' as const }, { ...source!, seq: 3, kind: 'limit' as const }];
    const html = drawn({ trail: { ...trail, item: { ...trail.item, status: 'running' }, steps: [source!, ...steps] } });
    expect(html.match(/data-failed="true"/g)).toHaveLength(1);
    expect(html).toContain('Trail · from Linear · running');
    expect(drawn({ trail: { ...trail, item: { ...trail.item, status: 'routed' } } })).not.toContain('routed');
  });

  it('shows what a replay found', () => {
    expect(drawn({ replayed: 'On v2 it would end at Start.' })).toContain('On v2 it would end at Start.');
  });

  it('takes no second replay until the first has ended', () => {
    const drafts = [{ id: 'd', name: 'v2', graph: { sources: [], nodes: [] } }] as unknown as TrailViewProps['drafts'];
    expect(drawn({ drafts })).not.toContain('aria-busy');
    expect(drawn({ drafts, replaying: true })).toMatch(/<button[^>]*aria-busy="true"[^>]*disabled=""/);
  });

  it('cannot open the huddle of an agent that is gone', () => {
    expect(drawn()).toMatch(/aria-disabled="false"[^>]*>(<[^>]*>)*Open huddle/);
    expect(drawn({ hasAgent: () => false })).toMatch(/aria-disabled="true"[^>]*>(<[^>]*>)*Open huddle/);
  });
});

/** The first element under `node` that `matches`: TrailView holds no state, so it can be called and walked. */
function find(node: unknown, matches: (props: Record<string, unknown>) => boolean): Record<string, unknown> | undefined {
  if (Array.isArray(node)) return node.map((each) => find(each, matches)).find((found) => found !== undefined);
  if (typeof node !== 'object' || node === null || !('props' in node)) return undefined;
  const shown = node.props as Record<string, unknown>;
  return matches(shown) ? shown : find(shown.children, matches);
}

describe('what the trail can do', () => {
  it('closes, opens the huddle, replays on the draft picked and copies the trail', () => {
    const done: string[] = [];
    const drafts = [{ id: 'd', name: 'v2', graph: { sources: [], nodes: [] } }] as unknown as TrailViewProps['drafts'];
    const view = TrailView({ ...props, drafts, onClose: () => done.push('close'), onOpenHuddle: (id) => done.push(id), onReplay: ({ id }) => done.push(id), onCopy: (text) => done.push(text.split('\n')[0]!) });
    const press = (matches: (shown: Record<string, unknown>) => boolean) => (find(view, matches)!.onClick as () => void)();
    press((shown) => shown['aria-label'] === 'Close the trail');
    press((shown) => shown.children === 'Open huddle');
    (find(view, (shown) => shown.entries !== undefined)!.entries as { onSelect(): void }[])[0]!.onSelect();
    press((shown) => shown['aria-label'] === 'Copy trail');
    expect(done).toEqual(['close', 'agent-1', 'd', 'Fix drag snap (from Linear)']);
  });
});
