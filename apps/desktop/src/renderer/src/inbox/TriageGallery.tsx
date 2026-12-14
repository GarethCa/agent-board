import type { Agent } from '@agent-board/daemon/protocol';
import { useState, type ReactNode } from 'react';
import { needsYouEffortSections } from '../../../shared/needs-you';
import { ToastView } from '../ui';
import { Inbox } from './Inbox';
import { SECTION_AGENTS } from './NeedsYouSectionsGallery';
import { dismissingText } from './dismiss-later';
import { TriageRun } from './TriageRun';
import { dismissTriage, leaveTriage, resetTriage, skipTriage, startOrResumeTriage, startTriage, triageKey, updateTriage, type TriageRun as Run } from './triage';

const listed = (agents: readonly Agent[]) => needsYouEffortSections(agents, 'explicit', new Set());
const without = (...ids: string[]) => SECTION_AGENTS.filter((agent) => !ids.includes(agent.sessionId));
const keyOf = (id: string) => triageKey(listed(SECTION_AGENTS).flatMap((section) => section.rows).find((row) => row.agent.sessionId === id)!);

/** The run started on the whole gallery list, then `change`d: a card no longer listed counts as answered. */
const runOf = (change: (run: Run) => Run = (run) => run) => change(startTriage(listed(SECTION_AGENTS)));

function Cell({ caption, children, toast }: { caption: string; children: ReactNode; toast?: ReactNode }) {
  return (
    <figure className="gallery-triage-cell">
      <div className="gallery-triage-panel">{children}</div>
      {toast}
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

function Run({ run, agents }: { run: Run; agents: readonly Agent[] }) {
  return (
    <section className="inbox">
      <TriageRun run={run} sections={listed(agents)} agents={agents} zones={[]} now={Date.now()} onOpen={() => {}} />
    </section>
  );
}

/**
 * A triage run's states: its first card, a card dismissed with its Undo, the carry line between sections, an outside
 * card with Copy and I've done it, the list's Resume line once left, and All clear.
 */
export function TriageGallery() {
  const dismissed = runOf((run) => dismissTriage(run, keyOf('gallery-stuck')));
  const carried = without('gallery-stuck', 'gallery-crashed', 'gallery-limits');
  const outside = without('gallery-stuck', 'gallery-crashed', 'gallery-limits', 'gallery-ledger');
  // The window's run, left after one skip and one answer: the list draws its Resume line from it, as in the app.
  useState(() => {
    resetTriage();
    startOrResumeTriage(listed(SECTION_AGENTS));
    updateTriage((run) => skipTriage(run, keyOf('gallery-stuck')));
    leaveTriage(listed(without('gallery-crashed')));
  });
  return (
    <section className="gallery-triage" data-testid="triage-gallery">
      <Cell caption="A card: answers on 1, 2, 3">
        <Run run={runOf()} agents={SECTION_AGENTS} />
      </Cell>
      <Cell
        caption="Dismissed, with Undo; the run moves on"
        toast={<ToastView message={dismissingText('Search index', 'flag')} action={{ label: 'Undo', onClick: () => {} }} dismissible={false} onDismiss={() => {}} />}
      >
        <Run run={dismissed} agents={without('gallery-stuck')} />
      </Cell>
      <Cell caption="One click done: on to Read, then decide">
        <Run run={runOf()} agents={carried} />
      </Cell>
      <Cell caption="Outside the app: Copy, then I've done it">
        <Run run={runOf()} agents={outside} />
      </Cell>
      <Cell caption="Left: the list keeps the run's place">
        <Inbox agents={without('gallery-crashed')} zones={[]} onOpen={() => {}} heading={false} />
      </Cell>
      <Cell caption="All clear">
        <Run run={runOf((run) => dismissTriage(run, keyOf('gallery-crashed')))} agents={[]} />
      </Cell>
    </section>
  );
}
