import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import { describe, expect, it } from 'vitest';
import { contains } from '../geometry';
import { dropPlace } from './place-session';
import { inNextZone, landingIn, landingWords, movesTile, shiftToShow, snapped, spokenLanding, startSpot, stepped, tileAt } from './placing';

const unbound = { id: 'z', name: 'web', repoRoot: null, clone: null, defaultRepo: null };
const repo = { ...unbound, repoRoot: '/code/app' };
const cloning = { ...unbound, clone: { repo: 'acme/app', path: '/r', phase: null, percent: null } };

describe('what the tile says a click does', () => {
  it('starts an agent at once in a repo zone', () => {
    expect(landingIn('agent', repo)).toEqual({ zone: { id: 'z', name: 'web' }, does: 'start' });
    expect(landingWords(landingIn('agent', repo), 'click')).toBe('Click to start it here');
    expect(landingWords(landingIn('agent', repo), 'drag')).toBe('Let go to start it here');
    expect(landingWords(landingIn('agent', repo), 'keys')).toBe('↵ to start it here');
  });

  it('asks first in a zone with no repo, and on bare board', () => {
    expect(landingWords(landingIn('agent', unbound), 'click')).toBe('Click to set it up here');
    expect(landingIn('agent', undefined)).toEqual({ zone: null, does: 'ask' });
  });

  it('says why not while the zone clones', () => {
    expect(landingWords(landingIn('agent', cloning), 'click')).toBe('Available after clone finishes');
  });

  it('starts a shell anywhere', () => {
    for (const zone of [repo, unbound, undefined]) expect(landingWords(landingIn('shell', zone), 'click')).toBe('Click to start it here');
  });

  it('is read out with the zone it is in, the key by its name', () => {
    expect(spokenLanding(landingIn('agent', repo))).toBe('In web. Enter to start it here');
    expect(spokenLanding(landingIn('agent', undefined))).toBe('On the board. Enter to set it up here');
    expect(spokenLanding(landingIn('agent', cloning))).toBe('In web. Available after clone finishes');
  });

  it('says letting go cancels, dragged where no tile can go', () => {
    expect(landingWords(undefined, 'drag')).toBe('Let go to cancel');
  });
});

const view = { x: 0, y: 0, width: 1600, height: 1000 };
const left = { id: 'left', x: 40, y: 100, width: 700, height: 500 };
const right = { id: 'right', x: 840, y: 100, width: 700, height: 500 };
const below = { id: 'below', x: 40, y: 2000, width: 700, height: 500 };

describe('moving the tile by keyboard', () => {
  it('starts in a free place in the current zone, else the first in view, clear of what is there', () => {
    expect(contains(right, startSpot(view, [left, right], [], 'right'))).toBe(true);
    const first = startSpot(view, [right, left], []);
    expect(contains(left, first)).toBe(true);
    const second = startSpot(view, [right, left], [tileAt(first)]);
    expect(contains(left, second)).toBe(true);
    expect(second).not.toEqual(first);
  });

  it('goes past a full zone, and starts in the middle of the view with no zone in it', () => {
    expect(contains(right, startSpot(view, [left, right], [left]))).toBe(true);
    expect(startSpot(view, [below], [])).toEqual(snapped({ x: 800, y: 500 }));
  });

  it('never starts in a zone that refuses it, as while it clones, though it is the current one', () => {
    const spot = startSpot(view, [left, right], [], 'left', (zoneId) => zoneId === 'left');
    expect(contains(right, spot)).toBe(true);
  });

  it('lands where it is seen', () => {
    const at = startSpot(view, [left], []);
    const { x, y } = tileAt(at);
    expect(dropPlace(at, [left])).toEqual({ zoneId: 'left', x: x - left.x, y: y - left.y });
  });

  it('steps along the grid it is put down on', () => {
    const at = snapped({ x: 503, y: 411 });
    expect(stepped({ x: 503, y: 411 }, 'ArrowRight')).toEqual({ x: at.x + 20, y: at.y });
    expect(stepped(at, 'ArrowUp')).toEqual({ x: at.x, y: at.y - 20 });
    expect(movesTile('ArrowUp')).toBe(true);
    expect(movesTile('Enter')).toBe(false);
  });

  it('goes to the next zone and back, round the ends, and in from bare board', () => {
    const zones = [below, right, left];
    const zoneAt = (from: string | null, key: string) => dropPlace(inNextZone(zones, [], from, key)!, zones).zoneId;
    expect(zoneAt('left', 'ArrowRight')).toBe('right');
    expect(zoneAt('right', 'ArrowDown')).toBe('below');
    expect(zoneAt('below', 'ArrowRight')).toBe('left');
    expect(zoneAt('left', 'ArrowLeft')).toBe('below');
    expect(zoneAt(null, 'ArrowRight')).toBe('left');
    expect(zoneAt(null, 'ArrowUp')).toBe('below');
  });

  it('goes to the middle of a full zone, and nowhere with no other', () => {
    expect(inNextZone([left, right], [right], 'left', 'ArrowRight')).toEqual(snapped({ x: 1190, y: 350 }));
    expect(inNextZone([left], [], 'left', 'ArrowRight')).toBeUndefined();
    expect(inNextZone([], [], null, 'ArrowRight')).toBeUndefined();
  });
});

describe('shiftToShow', () => {
  const tile = (x: number, y: number) => ({ x, y, ...AGENT_TILE_SIZE });

  it('leaves the view alone while the tile is in it', () => {
    expect(shiftToShow(tile(100, 100), view)).toEqual({ x: 0, y: 0 });
  });

  it('moves it only as far as it must, either way', () => {
    expect(shiftToShow(tile(-30, 100), view)).toEqual({ x: -30, y: 0 });
    expect(shiftToShow(tile(1600 - AGENT_TILE_SIZE.width + 20, 1000), view)).toEqual({ x: 20, y: AGENT_TILE_SIZE.height });
  });
});
