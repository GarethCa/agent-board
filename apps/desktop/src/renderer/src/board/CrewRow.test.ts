import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { crewOpens, CrewRowView } from './CrewRow';
import { crewRow, type HelperIcon } from './huddle';

const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8');

const icon = (name: string, state: HelperIcon['state'], kind: HelperIcon['kind'] = 'build'): HelperIcon => ({
  sessionId: `s-${name}`,
  name,
  title: `${name}: ${state}`,
  kind,
  state,
  word: state === 'you' ? 'Needs you' : state === 'sleep' ? 'Idle' : state[0]!.toUpperCase() + state.slice(1),
  line: 'on it',
  frozen: undefined,
  harness: 'claude',
});
const crew = [icon('Builder', 'working'), icon('Reviewer', 'you', 'review'), icon('Designer', 'done', 'design'), icon('Docs', 'sleep'), icon('Tester', 'working'), icon('Fixer', 'failed')];

type Props = { 'data-testid'?: string; 'data-crew-more'?: string; onClick?: (event: { stopPropagation(): void }) => void; onDoubleClick?: (event: { stopPropagation(): void }) => void; children?: ReactNode };

/** Every element of the row's tree with the test id, in order. */
function found(node: ReactNode, testId: string): ReactElement<Props>[] {
  if (!isValidElement<Props>(node)) return [];
  const own = node.props['data-testid'] === testId ? [node] : [];
  return [...own, ...Children.toArray(node.props.children).flatMap((child) => found(child, testId))];
}

const view = (icons: HelperIcon[], button = false) => {
  const onRobot = vi.fn();
  const onMore = vi.fn();
  const tree = CrewRowView({ row: crewRow(icons, { button }), tight: crewRow(icons, { button, tight: true }), style: 'off', onRobot, onMore });
  return { tree, onRobot, onMore };
};
const event = () => ({ stopPropagation: vi.fn() });

describe("a huddle's crew row", () => {
  it('opens the pop-up on a robot’s helper, and never the tile under it', () => {
    const { tree, onRobot, onMore } = view(crew.slice(0, 3));
    const robots = found(tree, 'huddle-crew-robot');
    expect(robots).toHaveLength(3);
    const click = event();
    robots[1]!.props.onClick!(click);
    // Sorted: the one that needs you first, then the working one, then the done one.
    expect(onRobot).toHaveBeenCalledWith('s-Builder');
    expect(click.stopPropagation).toHaveBeenCalledOnce();
    const double = event();
    robots[1]!.props.onDoubleClick!(double);
    expect(double.stopPropagation).toHaveBeenCalledOnce();
    expect(onMore).not.toHaveBeenCalled();
  });

  it('opens the huddle’s Board tab from its "+N", and never the tile under it', () => {
    const { tree, onRobot, onMore } = view(crew);
    const more = found(tree, 'huddle-crew-more');
    expect(more.map((each) => each.props['data-crew-more'])).toEqual(['full', 'tight']);
    const click = event();
    more[0]!.props.onClick!(click);
    expect(onMore).toHaveBeenCalledOnce();
    expect(click.stopPropagation).toHaveBeenCalledOnce();
    const double = event();
    more[0]!.props.onDoubleClick!(double);
    expect(double.stopPropagation).toHaveBeenCalledOnce();
    expect(onRobot).not.toHaveBeenCalled();
  });

  it('is a group named by its helpers, each robot titled, and its "+N" lists the helpers it holds, orange while one needs you', () => {
    const html = renderToStaticMarkup(createElement(() => view(crew).tree));
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="6 helpers: Reviewer needs you, Fixer failed, Builder working, Tester working, Docs idle, Designer done"');
    expect(html).toContain('title="Reviewer · needs you · on it"');
    expect(html).toContain('>+4<');
    expect(html).toContain('title="Builder · working · on it\nTester · working · on it\nDocs · idle · on it\nDesigner · done · on it"');
    // The tight "+N" holds every helper but the first; the one that needs you is shown, so neither "+N" is orange.
    expect(html).toContain('>+5<');
    expect(html).not.toContain('data-ask');
    const asking = renderToStaticMarkup(createElement(() => view([...crew.slice(0, 4), icon('Late', 'you')], true).tree));
    expect(asking).toMatch(/data-crew-more="full" data-ask="true"/);
  });

  it('draws no "+N" while every helper has a robot, and with characters off each kind’s icon in its state’s ring', () => {
    const html = renderToStaticMarkup(createElement(() => view(crew.slice(0, 1)).tree));
    expect(html).not.toContain('huddle-crew-more');
    expect(html).toContain('class="huddle-helper-card-icon huddle-crew-icon" data-state="working"');
  });

  it('opens the huddle’s pop-up on a robot’s helper, and the huddle’s Board tab from its "+N"', () => {
    const popUp = vi.fn();
    const openHuddleBoard = vi.fn();
    const chat = { sessionId: 'chat' } as Agent;
    const { onRobot, onMore } = crewOpens({ popUp, openHuddleBoard }, chat);
    onRobot('s-Builder');
    expect(popUp).toHaveBeenCalledWith(chat, undefined, 's-Builder');
    onMore();
    expect(openHuddleBoard).toHaveBeenCalledWith('chat');
  });

  it('frosts a helper that has stopped, with characters off, as the Board tab does', () => {
    const html = renderToStaticMarkup(createElement(() => view([{ ...icon('Builder', 'failed'), frozen: 'exited' }]).tree));
    expect(html).toContain('data-frozen="exited"');
    expect(html).toContain('class="huddle-helper-frost" data-testid="huddle-helper-frost" data-kind="exited"');
  });

  it('measures the footer with nothing shrunk, its chips and tags too, so a footer that doesn’t wrap still draws the row tight', () => {
    // The footer lets a chip or tag give way with a two-class rule; the measuring rule must weigh as much and come after it.
    const giveWay = css.indexOf('.hybrid-tile-footer > :is(.ui-chip, .ui-tag) {');
    const measuring = css.indexOf('[data-fold-measuring] > :is(*, .ui-chip, .ui-tag) {');
    expect(giveWay).toBeGreaterThan(-1);
    expect(measuring).toBeGreaterThan(giveWay);
    expect(css.slice(measuring)).toMatch(/^[^{]*\{\s*flex-shrink: 0;/);
  });
});
