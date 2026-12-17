// The chips under New agent's task box that open a card (or a menu): where it works, an issue, its launch settings.
import { useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { GitBranch, SlidersHorizontal } from 'lucide-react';
import type { Agent, Zone } from '@agent-board/daemon/protocol';
import { ErrorText, Field, Hint, Input, Popover, Segmented, Select, Textarea, type SegmentedOption } from '../ui';
import { choice } from './AgentSetup';
import { ChipMenu, useChipOpen } from './chip-lock';
import { IssuePicker, type PickedIssue } from './IssuePicker';
import { branchText, checkoutText, launchCount, reviewsText, type Checkout } from './new-agent-text';
import { PickerChip } from './PickerChip';
import { repoName } from './tiles';

const CHECKOUTS: readonly (SegmentedOption<Checkout> & { hint: string })[] = [
  {
    id: 'main',
    label: 'Main checkout',
    hint: "Works in the repo's own folder, on the branch checked out there. Agents it starts get worktrees of their own.",
  },
  { id: 'worktree', label: 'New worktree', hint: 'Works in a worktree and branch of its own, as any agent does.' },
];

/** The branches typed for an agent in a group: the repo's branch to cut from (or to review), and its new branch. */
export interface Branches {
  base: string;
  onBase(branch: string): void;
  /** '' for the one made from its name. */
  branch: string;
  onBranch(branch: string): void;
}

interface CardChipProps {
  label: string;
  chip: ReactElement;
  children: ReactNode;
  /** Whether it is open, for a chip that needs to know. */
  openState?: [open: boolean, setOpen: (open: boolean) => void];
  onCloseAutoFocus?(event: Event): void;
}

/** A card of fields from a chip. ↵ in a one-line field is done with it, as Esc is: what is typed stays. */
function CardChip({ label, chip, children, openState, onCloseAutoFocus }: CardChipProps) {
  const [open, setOpen] = useChipOpen(openState);
  return (
    <Popover
      aria-label={label}
      className="new-agent-card"
      open={open}
      onOpenChange={setOpen}
      onCloseAutoFocus={onCloseAutoFocus}
      content={
        <div
          className="new-agent-card-fields"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) setOpen(false);
          }}
        >
          {children}
        </div>
      }
    >
      {chip}
    </Popover>
  );
}

const BranchInput = ({ label, value, placeholder, onChange }: { label: string; value: string; placeholder: string; onChange(value: string): void }) => (
  <Input icon={<GitBranch />} className="add-zone-mono" aria-label={label} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
);

const BranchFields = ({ base, onBase, branch, onBranch }: Branches) => (
  <>
    <Field label="Start from">
      <BranchInput label="Base branch" placeholder="HEAD, what is checked out now" value={base} onChange={onBase} />
    </Field>
    <Field label="New branch">
      <BranchInput label="New branch" placeholder="From its name" value={branch} onChange={onBranch} />
    </Field>
  </>
);

/** An agent's new branch in a group's repo, and the branch it is cut from. */
export function BranchChip(branches: Branches) {
  return (
    <CardChip label="Branch" chip={<PickerChip gives icon={<GitBranch />} {...branchText(branches.base, branches.branch)} />}>
      <BranchFields {...branches} />
    </CardChip>
  );
}

interface ReviewsChipProps {
  zone: Zone | undefined;
  /** The agents whose branches it can review. */
  candidates: readonly Agent[];
  /** The one it reviews: none for a branch of the repo's. */
  reviewed: Agent | undefined;
  /** Takes a candidate's session id, or '' for a branch of the repo's. */
  onReviewed(sessionId: string): void;
  /** In a group's repo: the branch typed to review, with no agent picked. */
  branches: Branches | undefined;
}

/** What a reviewer reviews: an agent's branch, or the repo's own. In a group's repo, its card can name another branch. */
export function ReviewsChip({ zone, candidates, reviewed, onReviewed, branches }: ReviewsChipProps) {
  const button = useRef<HTMLButtonElement>(null);
  /** The repo's own branch was picked from the menu, which a card then replaces: its chip takes the focus in the menu's place. */
  const toCard = useRef(false);
  const [cardOpen, setCardOpen] = useState(false);
  const chip = <PickerChip ref={button} gives icon={<GitBranch />} {...reviewsText(reviewed, branches?.base ?? '')} />;
  const named = (agent: Agent) => `${agent.name} · ${agent.branch}${agent.repoRoot === zone?.repoRoot ? '' : ` (${repoName(agent.repoRoot)})`}`;
  const own = "The repo's checked-out branch";
  // Picking an agent can take the branches away. The card stays until it is closed, so its Esc doesn't reach the pop-up.
  if (branches === undefined && !cardOpen) {
    return (
      <ChipMenu
        entries={[
          ...candidates.map((agent) => ({ ...choice(named(agent), agent === reviewed, () => onReviewed(agent.sessionId)), id: agent.sessionId })),
          choice(own, reviewed === undefined, () => {
            toCard.current = true;
            onReviewed('');
          }),
        ]}
        onCloseFocus={(event) => {
          if (!toCard.current) return;
          toCard.current = false;
          event.preventDefault();
          button.current?.focus();
        }}
      >
        {chip}
      </ChipMenu>
    );
  }
  return (
    <CardChip
      label="Reviews"
      chip={chip}
      openState={[cardOpen, setCardOpen]}
      onCloseAutoFocus={(event) => {
        if (branches !== undefined) return;
        // The menu's chip has replaced the card's: it takes the focus, unless a press gave that to another control.
        event.preventDefault();
        if (document.activeElement?.contains(button.current) !== false) button.current?.focus();
      }}
    >
      <Field label="Reviews">
        <Select value={reviewed?.sessionId ?? ''} onChange={(event) => onReviewed(event.target.value)}>
          {candidates.map((agent) => (
            <option key={agent.sessionId} value={agent.sessionId}>
              {named(agent)}
            </option>
          ))}
          <option value="">{own}</option>
        </Select>
      </Field>
      {reviewed === undefined && branches !== undefined && (
        <Field label="Branch to review">
          <BranchInput label="Branch to review" placeholder="HEAD, what is checked out now" value={branches.base} onChange={branches.onBase} />
        </Field>
      )}
    </CardChip>
  );
}

/** Where an orchestrator works. In a group's repo, its card names the branches of a new worktree. */
export function CheckoutChip({ checkout, onCheckout, branches }: { checkout: Checkout; onCheckout(checkout: Checkout): void; branches: Branches | undefined }) {
  const picked = CHECKOUTS.find((each) => each.id === checkout)!;
  const chip = <PickerChip gives icon={<GitBranch />} {...checkoutText(checkout, branches)} />;
  if (branches === undefined) {
    return <ChipMenu entries={CHECKOUTS.map((each) => choice(checkoutText(each.id, undefined).text, each === picked, () => onCheckout(each.id), each.hint))}>{chip}</ChipMenu>;
  }
  return (
    <CardChip label="Checkout" chip={chip}>
      <div className="ui-field">
        <Segmented<Checkout> aria-label="Checkout" value={checkout} onChange={onCheckout} options={CHECKOUTS} />
        <Hint>{picked.hint}</Hint>
      </div>
      {checkout === 'worktree' && <BranchFields {...branches} />}
    </CardChip>
  );
}

/** + Issue: picks one from the zone's tracker to start from, then gives the task the cursor. */
export function IssueChip({ zone, task, onPick }: { zone: Zone; task: RefObject<HTMLTextAreaElement | null>; onPick(issue: PickedIssue): void }) {
  const [open, setOpen] = useChipOpen();
  return (
    <Popover
      aria-label="Issue"
      className="new-agent-card"
      open={open}
      onOpenChange={setOpen}
      content={
        <IssuePicker
          zone={zone}
          selected={undefined}
          onSelect={(issue) => {
            if (issue === undefined) return;
            setOpen(false);
            onPick(issue);
            task.current?.focus();
          }}
        />
      }
    >
      <PickerChip adds text="Issue" title="Start from an issue in the zone's tracker" />
    </Popover>
  );
}

interface LaunchChipProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Its env vars as typed, one NAME=value a line. */
  value: string;
  onChange(value: string): void;
  /** What can't be read in them, once Start has tried. */
  error: string | undefined;
}

/** Its launch settings: + until one is typed, then how many there are. Start opens it on a line that can't be read. */
export function LaunchChip({ open, onOpenChange, value, onChange, error }: LaunchChipProps) {
  const [shown, setShown] = useChipOpen([open, onOpenChange]);
  const count = launchCount(value);
  return (
    <Popover
      aria-label="Launch settings"
      className="new-agent-card"
      open={shown}
      onOpenChange={setShown}
      content={
        <div className="new-agent-card-fields">
          <Field label="Launch settings" hint="Env vars it starts with, kept through restarts. Only their names are shown.">
            <Textarea
              className="add-zone-mono"
              rows={3}
              value={value}
              spellCheck={false}
              aria-invalid={error !== undefined}
              placeholder="NAME=value, one a line"
              onChange={(event) => onChange(event.target.value)}
            />
          </Field>
          {error !== undefined && <ErrorText>{error}</ErrorText>}
        </div>
      }
    >
      <PickerChip
        adds={count === 0}
        icon={<SlidersHorizontal />}
        text="Launch settings"
        data-invalid={error !== undefined || undefined}
        end={count > 0 && <span className="new-agent-count">{count}</span>}
      />
    </Popover>
  );
}
