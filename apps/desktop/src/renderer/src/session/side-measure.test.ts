import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WindowPane } from '@agent-board/daemon/window-layout';
import { EXPANDED_SIZE } from '../board/expanded';
import { DEFAULT_DETAILS_WIDTH } from './details-width';
import { screenRoom } from './side-measure';
import { NO_ROOM, noRoomForSide } from './side-room';

const css = (name: string) => readFileSync(join(import.meta.dirname, '..', name), 'utf8');
const tokens = css('tokens.css');
const app = css('app.css');
const tokenOf = (name: string) => new RegExp(`^ *${name}: ([^;]+);`, 'm').exec(tokens)?.[1] ?? '';

/** The width of the border at each side of an expanded tile. */
const TILE_BORDER = Number(/^\.expanded-tile \{[^}]*\bborder: (\d+)px /m.exec(app)?.[1]);

beforeEach(() => {
  vi.stubGlobal('window', { devicePixelRatio: 2 });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: tokenOf }));
  // A canvas measures in single precision, a hair over the terminal font's advance of 0.6 of its size.
  const context = { font: '', measureText: () => ({ width: Math.fround(0.6 * parseFloat(context.font)), fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 4 }) };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
});
afterEach(() => vi.unstubAllGlobals());

const side = (id: string): WindowPane => ({ type: 'pane', id, tabs: [{ kind: 'web', id, url: '' }], active: `web:${id}` });

/** Why a tile `width` px wide, its sidebar open at its default width, can't be split side by side. */
function refused(width: number) {
  const panes = { offsetWidth: width - 2 * TILE_BORDER - DEFAULT_DETAILS_WIDTH, offsetHeight: EXPANDED_SIZE.height };
  const room = screenRoom({ querySelector: () => panes } as unknown as HTMLElement);
  expect(room).toBeDefined();
  const [first, second] = [side('a'), side('b')];
  return noRoomForSide(first, { type: 'split', id: 'split', direction: 'horizontal', ratio: 0.5, first, second }, (layout) => layout, room);
}

describe('an expanded tile at its first size, its sidebar open', () => {
  it('has room for two sides, at the default text size', () => {
    expect(refused(EXPANDED_SIZE.width)).toBeUndefined();
  });

  it('is only a few px wider than two sides need', () => {
    expect(refused(EXPANDED_SIZE.width - 4)).toBe(NO_ROOM.columns);
  });

  it('counts the sidebar at the width it is drawn at', () => {
    expect(tokenOf('--size-details')).toBe(`${DEFAULT_DETAILS_WIDTH}px`);
  });
});
