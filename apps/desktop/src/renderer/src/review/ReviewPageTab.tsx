import { useId, useState } from 'react';
import { Bot, CircleAlert, CircleCheck, CircleDashed, Send } from 'lucide-react';
import type { Agent, ReviewButton as ReviewButtonData, ReviewPage, ReviewPress, ReviewPressParams } from '@agent-board/daemon/protocol';
import { MAX_PRESS_NOTE } from '@agent-board/daemon/protocol';
import type { ReviewPageSurface } from '@agent-board/daemon/window-layout';
import type { ShelfActions } from '../session/AgentShelves';
import { useDiffJump } from '../session/diff-jump';
import { PAGE_ICON_COMPONENTS } from '../session/page-icons';
import type { DiffPlace } from '../session/pr-diff';
import { usePullRequest } from '../session/use-pull-request';
import { Button, Dialog, ErrorText, Field, Tabs, Textarea } from '../ui';
import { useAction } from '../use-action';
import { shortWhen } from '../when';
import { DraftBlock } from './blocks/DraftBlock';
import { ReviewBlockView } from './blocks/ReviewBlockView';
import { ReviewButtons } from './blocks/ReviewButton';
import { countFindings } from './blocks/review-words';
import { VerdictBlock } from './blocks/VerdictBlock';
import { askAfterSend, askOf, buttonStates, commitStanding, cutShort, findingCount, offReason, openTabIndex, pageFindings, pageOf, pressStep, rewrittenNotice, sheetDraft, shortCommit, writesAfter, type Asking, type HeadRead, type OpenTab } from './review-page';
import { useAllReviewPages } from './ReviewPagesProvider';

interface ReviewPageTabProps {
  surface: ReviewPageSurface;
  /** The agent that wrote the page. */
  agent: Agent;
  visible: boolean;
  actions: ShelfActions;
  /** Shows a place of the pull request's diff, in its tab beside this one. */
  onJump(place: DiffPlace): void;
}

/** A review page as a tab of its agent's window: read live, with its pull request's title from GitHub. */
export function ReviewPageTab({ surface, agent, visible, actions, onJump }: ReviewPageTabProps) {
  const pages = useAllReviewPages();
  const page = pageOf(pages, surface);
  const { details, head } = usePullRequest(surface, visible, (read) => writesAfter(pages, surface, read));
  const jumped = useDiffJump(surface);
  const press = useAction();
  if (page === undefined) return <div className="review-page" data-page-theme="match" data-testid="review-page" aria-busy />;
  return (
    <ReviewPageView
      page={page}
      agent={agent}
      pullRequest={details}
      head={head}
      jumped={jumped}
      actions={actions}
      busy={press.busy}
      error={press.error}
      onClearError={() => press.setError(undefined)}
      onJump={onJump}
      onPress={(params, done) => press.run(() => window.agentBoard.reviews.press(params), done)}
    />
  );
}

interface ReviewPageViewProps {
  page: ReviewPage;
  agent: Agent;
  /** The pull request as GitHub has it, once read. */
  pullRequest?: { title: string; author: string };
  /** Its head commit, once read: a review written on another says so. */
  head?: HeadRead;
  /** The place of the diff last jumped to. */
  jumped?: DiffPlace;
  actions: ShelfActions;
  /** A press is on its way to the daemon. */
  busy: boolean;
  /** Why the last press wasn't sent. */
  error?: string;
  onClearError(): void;
  onJump(place: DiffPlace): void;
  /** Sends a press, calling `done` once the daemon has taken it. */
  onPress(params: ReviewPressParams, done?: () => void): void;
}

/**
 * A review page drawn: the pull request and the verdict, the agent's own tabs of blocks, what the user's presses came
 * to, and the agent's buttons at the foot. A button marked `confirm` asks first; any other sends at once.
 */
export function ReviewPageView({ page, agent, pullRequest, head, jumped, actions, busy, error, onClearError, onJump, onPress }: ReviewPageViewProps) {
  const id = useId();
  const [open, setOpen] = useState<OpenTab>();
  const [asked, setAsked] = useState<Asking>();
  const rewritten = cutShort(page, asked);
  const asking = rewritten ? undefined : asked;
  const index = openTabIndex(page.tabs, open);
  const tab = page.tabs[index];
  const states = buttonStates(page, agent);
  const off = offReason(agent);
  const footed = page.buttons.length > 0 || (off !== undefined && Object.keys(states).length > 0);
  const unsent = asking?.sent ? undefined : error;
  const press = (button: ReviewButtonData, findingId: string | undefined, confirmed?: { note: string }) => {
    const step = pressStep(page, button, findingId, confirmed);
    if (step.do === 'ask') {
      onClearError();
      setAsked(askOf(page, button, findingId, asked));
      return;
    }
    if (busy) return;
    if (confirmed !== undefined) setAsked((current) => current && { ...current, sent: true });
    onPress(step.params, () => setAsked((current) => askAfterSend(current, asked, confirmed !== undefined)));
  };
  const cancel = () => {
    if (asking?.sent) onClearError();
    setAsked(undefined);
  };
  const events = {
    buttonStates: states,
    jumped,
    onJump: (file: string, line?: number) => onJump({ file, ...(line === undefined ? {} : { line }) }),
    onPress: (_id: string, findingId: string | undefined, button: ReviewButtonData) => press(button, findingId),
  };
  const by = [
    ...(pullRequest === undefined ? [] : [`by @${pullRequest.author}`]),
    page.commit ? `reviewed by this agent at ${shortCommit(page.commit)}` : 'reviewed by this agent',
    ...(page.round === null ? [] : [`round ${page.round}`]),
    `written ${shortWhen(page.writtenAt)}`,
  ];
  const older = commitStanding(page, head) === 'older';
  return (
    <div className="review-page" data-page-theme="match" data-testid="review-page">
      <header className="review-page-head">
        <div className="review-page-about">
          <h3 className="review-page-title">
            {pullRequest === undefined ? page.pr : pullRequest.title}
            {pullRequest !== undefined && <span className="review-page-ref"> {page.pr}</span>}
          </h3>
          <p className="review-page-by">{by.join(' · ')}</p>
          {older && (
            <p className="review-page-older" role="status">
              These findings are from an older commit: the pull request is now at {shortCommit(head!.commit)}.
            </p>
          )}
        </div>
        <VerdictBlock verdict={page.verdict} findings={countFindings(pageFindings(page))} />
      </header>
      <div className="review-page-tab-row">
        <Tabs
          aria-label="The agent's tabs"
          tabs={page.tabs.map((each, at) => {
            const Icon = PAGE_ICON_COMPONENTS[each.icon];
            return { id: String(at), label: each.name, icon: <Icon aria-hidden />, count: findingCount(each) };
          })}
          value={String(index)}
          onChange={(value) => setOpen({ name: page.tabs[Number(value)]!.name, index: Number(value) })}
          ids={{ tab: (value) => `${id}-tab-${value}`, panel: `${id}-panel` }}
        />
        <span className="review-page-whose" title="Tabs written by the agent">
          <Bot aria-hidden />
          <span>Tabs written by the agent</span>
        </span>
      </div>
      <div className="review-page-body">
        <div className="review-page-blocks" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${index}`}>
          {tab?.blocks.map((block, at) => (
            <ReviewBlockView key={`${index}/${at}`} block={block} agent={agent} actions={actions} {...events} />
          ))}
        </div>
        <Activity page={page} onOpenLink={actions.openLink} />
      </div>
      {(rewritten || unsent !== undefined) && (
        <div className="review-page-notices">
          {rewritten && (
            <p className="review-page-rewritten" role="status">
              {rewrittenNotice(asked!)}
            </p>
          )}
          {unsent !== undefined && <ErrorText>{unsent}</ErrorText>}
        </div>
      )}
      {footed && (
        <footer className="review-page-foot">
          <p className="review-page-foot-note">{off === undefined ? 'The agent’s buttons. A press sends it a message; nothing reaches GitHub until it acts.' : `${off}, so its buttons are off.`}</p>
          <ReviewButtons buttons={page.buttons} states={states} onPress={events.onPress} />
        </footer>
      )}
      {asking !== undefined && (
        <PressSheet page={page} agent={agent} asking={asking} busy={busy} error={asking.sent ? error : undefined} onNote={(note) => setAsked({ ...asking, note })} onCancel={cancel} onSend={() => press(asking.button, asking.findingId, { note: asking.note })} />
      )}
    </div>
  );
}

/** Asks before a press is sent: what the button does, the draft it is about if there is one, and a note to go with it. */
function PressSheet({ page, agent, asking, busy, error, onNote, onCancel, onSend }: { page: ReviewPage; agent: Agent; asking: Asking; busy: boolean; error?: string; onNote(note: string): void; onCancel(): void; onSend(): void }) {
  const { button, findingId, note } = asking;
  const draft = sheetDraft(page, findingId);
  const finding = pageFindings(page).find((each) => each.id === findingId);
  return (
    <Dialog
      title={`Send “${button.label}” to ${agent.name}?`}
      data-testid="review-press-sheet"
      onClose={onCancel}
      submitKey
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={<Send />} disabled={busy}>
            Send
          </Button>
        </>
      }
    >
      <p className="review-page-sheet-what">
        This tells the agent you pressed “{button.label}”{finding === undefined ? ` on ${page.pr}` : ` on its finding “${finding.title}”`}. Send only messages the agent. It then acts on GitHub as you, and answers here.
        {draft !== undefined && ' Its draft:'}
      </p>
      {draft !== undefined && <DraftBlock block={draft} />}
      <Field label="Add a note for the agent (optional)">
        <Textarea value={note} maxLength={MAX_PRESS_NOTE} rows={2} onChange={(event) => onNote(event.target.value)} />
      </Field>
      {error !== undefined && <ErrorText>{error}</ErrorText>}
    </Dialog>
  );
}

/** How many of the newest presses the Activity list shows. */
const SHOWN_PRESSES = 5;

const WAITING: Record<Exclude<ReviewPress['state'], 'answered'>, string> = {
  sent: 'Waiting for the agent…',
  queued: 'Queued until the agent’s turn ends',
  'no-answer': 'The agent’s turn ended with no answer',
};

/** The user's newest presses, newest first, each with the agent's answer. */
function Activity({ page, onOpenLink }: { page: ReviewPage; onOpenLink(url: string): void }) {
  if (page.presses.length === 0) return null;
  const findings = pageFindings(page);
  return (
    <section className="review-page-activity" aria-label="Activity" data-testid="review-activity">
      <h4>Activity</h4>
      <ul>
        {page.presses
          .slice(-SHOWN_PRESSES)
          .reverse()
          .map(({ id, label, findingId, note, state, at, reply }) => {
            const finding = findings.find((each) => each.id === findingId);
            const Icon = reply === null ? CircleDashed : reply.ok ? CircleCheck : CircleAlert;
            return (
              <li key={id} data-state={state}>
                <p>
                  You pressed “{label}”{finding !== undefined && ` on “${finding.title}”`}
                  <time dateTime={at}>{shortWhen(at)}</time>
                </p>
                {note !== null && <p className="review-page-activity-note">{note}</p>}
                <p className="review-page-activity-reply" data-tone={reply === null ? undefined : reply.ok ? 'success' : 'waiting'}>
                  <Icon aria-hidden />
                  <span>{reply?.text ?? (state === 'answered' ? 'Answered' : WAITING[state])}</span>
                  {reply !== null && reply.link !== null && (
                    <button type="button" className="review-page-activity-link" onClick={() => onOpenLink(reply.link!)}>
                      View on GitHub
                    </button>
                  )}
                  {reply !== null && <time dateTime={reply.at}>{shortWhen(reply.at)}</time>}
                </p>
              </li>
            );
          })}
      </ul>
    </section>
  );
}
