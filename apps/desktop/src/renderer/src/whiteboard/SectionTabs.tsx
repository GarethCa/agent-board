import { useEffect, useRef, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Plus, Presentation, X } from 'lucide-react';
import type { WhiteboardItem } from '@agent-board/daemon/protocol';
import { sectionTitleOf } from '@agent-board/daemon/whiteboard-scope';
import { keyText } from '../keys/registry';
import { Button, Island, IslandSeparator, scrollIntoTrack, ToolButton, useSidewaysScroll } from '../ui';
import { tabPaint } from './sections';
import type { ShownSection } from './use-shown-section';

const paintOf = (section: WhiteboardItem, at: number): CSSProperties => {
  const { color, ink } = tabPaint(section, at);
  return { background: color, color: ink };
};

/** The sections along the head of a sheet drawn on: each goes to its section, the one shown back to the whole sheet. */
export function SectionTabs({ on, onAdd, onDone }: { on: ShownSection; onAdd(): void; onDone(): void }) {
  const { sections, shown } = on;
  const track = useRef<HTMLDivElement>(null);
  useSidewaysScroll(track, true);
  useEffect(() => {
    if (shown !== undefined) scrollIntoTrack(track.current!, track.current!.querySelector('[aria-pressed="true"]'));
  }, [shown?.id]);
  const steps = sections.length > 1;
  const press = (run: () => void) => () => {
    run();
    onDone();
  };
  return (
    <div className="whiteboard-sections" role="group" aria-label="Sections" data-testid="whiteboard-sections" data-steps={steps || undefined}>
      <div ref={track} className="whiteboard-sections-track">
        {sections.map((section, at) => {
          const current = section.id === shown?.id;
          return (
            <button
              key={section.id}
              type="button"
              className="whiteboard-section-tab"
              style={paintOf(section, at)}
              aria-pressed={current}
              title={`${sectionTitleOf(section)}\n${current ? 'Show the whole whiteboard' : 'Show this section'}${steps ? ` · ${keyText('window.previousSection')} and ${keyText('window.nextSection')} step through them` : ''}`}
              onClick={press(() => on.show(current ? undefined : section))}
            >
              {sectionTitleOf(section)}
            </button>
          );
        })}
        <button type="button" className="whiteboard-section-tab" data-add="" onClick={onAdd}>
          <Plus aria-hidden />
          Section
        </button>
      </div>
      {sections.length > 0 && (
        <Button className="whiteboard-present" variant="ghost" size="sm" icon={<Presentation />} aria-label="Present" tooltip="Present: one section at a time, like slides" onClick={press(on.present)}>
          <span className="whiteboard-wide-only">Present</span>
        </Button>
      )}
    </div>
  );
}

/** The sections named over a tile's picture of a sheet. */
export function SectionNames({ sections }: { sections: readonly WhiteboardItem[] }) {
  if (sections.length === 0) return null;
  return (
    <div className="whiteboard-section-names" data-testid="whiteboard-section-names">
      {sections.map((section, at) => (
        <span key={section.id} className="whiteboard-section-tab" style={paintOf(section, at)}>
          {sectionTitleOf(section)}
        </span>
      ))}
    </div>
  );
}

/** Under a section presented: which it is, the ones each side of it, and the way out. */
export function PresentBar({ on, onDone }: { on: ShownSection; onDone(): void }) {
  const at = on.sections.findIndex((section) => section.id === on.shown?.id);
  return (
    <Island className="whiteboard-present-bar" role="toolbar" aria-label="Presenting" data-testid="whiteboard-present-bar" data-steps>
      <ToolButton label="Previous section" icon={<ChevronLeft />} disabled={at <= 0} onClick={() => on.step(-1)} />
      <span className="whiteboard-present-says" aria-live="polite">
        <b>{sectionTitleOf(on.sections[at]!)}</b> {at + 1} of {on.sections.length}
      </span>
      <ToolButton label="Next section" icon={<ChevronRight />} disabled={at === on.sections.length - 1} onClick={() => on.step(1)} />
      <IslandSeparator />
      <ToolButton
        label="Stop presenting"
        icon={<X />}
        shortcut="Esc"
        onClick={() => {
          on.leave();
          onDone();
        }}
      />
    </Island>
  );
}
