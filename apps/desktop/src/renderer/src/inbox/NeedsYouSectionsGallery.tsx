import type { Agent, AgentAsk, AgentFlag, PlanSummary } from '@agent-board/daemon/protocol';
import { galleryAgent } from '../board/TileGallery';
import { ToastView } from '../ui';
import { Inbox } from './Inbox';
import { dismissingText } from './dismiss-later';

/** A time `minutes` before the gallery is drawn, so a row's age always reads the same. */
export const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export const agent = (sessionId: string, name: string, fields: Partial<Agent>): Agent => ({
  ...galleryAgent('idle'),
  sessionId,
  name,
  permissions: [],
  ask: null,
  plan: null,
  flag: null,
  stepsWait: null,
  removeAsk: null,
  seen: false,
  trustFolder: null,
  undelivered: [],
  ...fields,
});

const flag = (id: number, reason: string, minutes: number, run?: string): AgentFlag => ({ id, reason, at: ago(minutes), to: 'user', via: null, ...(run === undefined ? {} : { run }) });

const ASK: AgentAsk = {
  id: 'gallery-ask',
  question: 'Where should the rate limiter live?',
  options: ['In the gateway', 'In each service'],
  freeText: false,
  askedAt: ago(4),
  expiresAt: ago(-26),
  onBoard: false,
  questions: [{ question: 'Where should the rate limiter live?', options: ['In the gateway', 'In each service'], freeText: false }],
  answers: [null],
  card: null,
};

const PLAN = { id: 'gallery-plan', version: 2, title: 'Move invoices to the new ledger', format: 'markdown', presentedAt: ago(18), expiresAt: null, left: true, decision: null, author: 'agent', path: null } as unknown as PlanSummary;

/** One of each section: a flag and a failure to clear in a click, a plan to read, and a command to run outside. */
export const SECTION_AGENTS: Agent[] = [
  agent('gallery-stuck', 'Search index', { flag: flag(1, 'Stuck: no progress for 40 minutes', 41) }),
  agent('gallery-limits', 'Rate limits', { state: 'waiting', ask: ASK }),
  agent('gallery-crashed', 'Nightly export', { state: 'failed', endedAt: ago(9), finishedAt: ago(9) }),
  agent('gallery-ledger', 'Ledger move', { state: 'waiting', plan: PLAN }),
  agent('gallery-auth', 'Release notes', { flag: flag(2, 'GitHub CLI is signed out, so I cannot open the pull request', 7, 'gh auth login') }),
];

/** The agent whose row the gallery shows dismissed, and the rest, as the list draws while its Undo waits. */
const DISMISSED = 'gallery-stuck';
const LEFT = SECTION_AGENTS.filter((each) => each.sessionId !== DISMISSED);

/**
 * The Needs-you list in its three sections, with one row in focus showing its Dismiss (the visual spec focuses it),
 * and the same list once that row is dismissed: hidden, with the toast whose Undo can still bring it back.
 */
export function NeedsYouSectionsGallery() {
  return (
    <section className="gallery-needs-you-sections" data-testid="needs-you-sections-gallery">
      <figure className="gallery-needs-you-sections-cell">
        <div className="gallery-needs-you-sections-inbox" data-testid="needs-you-sections-focused">
          <Inbox agents={SECTION_AGENTS} zones={[]} onOpen={() => {}} heading={false} />
        </div>
        <figcaption>A row in focus: Dismiss, or D</figcaption>
      </figure>
      <figure className="gallery-needs-you-sections-cell">
        <div className="gallery-needs-you-sections-inbox">
          <Inbox agents={LEFT} zones={[]} onOpen={() => {}} heading={false} />
        </div>
        <ToastView message={dismissingText('Search index', 'flag')} action={{ label: 'Undo', onClick: () => {} }} dismissible={false} onDismiss={() => {}} />
        <figcaption>Dismissed: the row is hidden while Undo can still stop it</figcaption>
      </figure>
    </section>
  );
}
