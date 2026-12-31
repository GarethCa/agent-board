import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../ui';
import { galleryAgent } from '../TileGallery';
import { AgentView, type AgentViewFrame } from './AgentView';

// Which width a chat takes is said by what draws it; the chat itself stands in, showing what it was told.
vi.mock('../../session/SessionBody', () => ({ SessionBody: ({ widthPlace }: { widthPlace: string }) => createElement('i', { 'data-place': widthPlace }) }));

const places = (html: string) => [...html.matchAll(/data-place="(\w+)"/g)].map((match) => match[1]);

const view = (frame?: AgentViewFrame) =>
  places(
    renderToStaticMarkup(
      createElement(ToastProvider, null, createElement(AgentView, { agent: galleryAgent('waiting'), nodeId: 'agent:a1', onClose: () => {}, root: createRef<HTMLElement>(), splitting: { agents: [] }, frame })),
    ),
  );

const frame: AgentViewFrame = { closer: null, menuEnd: [], drops: [], notice: undefined, onAttachState: () => {}, buttons: null };
const tile = { nodeId: 'agent:a1', headClassName: '', bodyClassName: '', status: null, narrow: () => false };

const source = (path: string) => [...readFileSync(join(import.meta.dirname, '../..', path), 'utf8').matchAll(/<(\w+)\b[^<]*?\bwidthPlace="(\w+)"/g)].map((match) => `${match[1]} ${match[2]}`);

describe('the place a chat takes its width from', () => {
  it('is the board in a tile opened in place, and full screen in a pop-up and in an agent window', () => {
    expect(view({ ...frame, tile })).toEqual(['board']);
    expect(view()).toEqual(['fullScreen']);
    expect(view(frame)).toEqual(['fullScreen']);
  });

  it('is its own for an agent it shows beside, in a side of its split', () => {
    const body = readFileSync(join(import.meta.dirname, '../../session/SessionBody.tsx'), 'utf8');
    expect(body).toContain('widthPlace={beside.widthPlace}');
  });

  // These draw nothing without the app's bridge, so what they say is read from their source.
  it("is full screen in a session window, and the board in a shell's tile and the Captain's panel, its View menu too", () => {
    expect(source('session/SessionWindow.tsx')).toEqual(['SessionBody fullScreen']);
    expect(source('board/ExpandedTile.tsx')).toEqual(['SessionBody board']);
    expect(source('master/MasterPanel.tsx')).toEqual(['ChatControls board', 'ChatView board']);
  });
});
