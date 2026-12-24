import { Fragment, useEffect, useRef } from 'react';
import { FINDING_SEVERITIES, type PullRequestDetails, type PullRequestFile, type PullRequestRef } from '@agent-board/daemon/protocol';
import { SEVERITY_LABEL, SEVERITY_TONE } from '../review/blocks/review-words';
import { findingsOn, shortCommit, type HeadRead, type PlacedFinding } from '../review/review-page';
import { useAllReviewPages } from '../review/ReviewPagesProvider';
import { diffJumpShown, useDiffJump, type DiffJump } from './diff-jump';
import { diffLines, diffTarget, lineIndex, type DiffPlace } from './pr-diff';
import { useDirectoryAgents } from './use-live-board';

/** A file's diff shorter than this shows open; a longer one is a click away, so the files after it stay in reach. */
const OPEN_DIFF_LENGTH = 20_000;

/** What a finding's note in the diff says: how much it matters, whose review it is from, and its title. */
export interface FindingNote extends PlacedFinding {
  from: string;
}

/**
 * The changed files, each with its diff. The findings of agents' review pages are marked on their lines, and the place a
 * review page asks for is scrolled to once this tab shows, and marked.
 */
export function PullRequestFiles({ pr, details, head, visible }: { pr: PullRequestRef; details: PullRequestDetails; head: HeadRead | undefined; visible: boolean }) {
  const jump = useDiffJump(pr);
  const placed = findingsOn(useAllReviewPages(), pr, head);
  const { agents } = useDirectoryAgents([]);
  const notes = placed.map((each): FindingNote => ({ ...each, from: agents?.find((agent) => agent.sessionId === each.sessionId)?.name ?? 'an agent' }));
  return <PullRequestFilesView details={details} notes={notes} jump={jump} visible={visible} />;
}

interface PullRequestFilesViewProps {
  details: Pick<PullRequestDetails, 'files' | 'filesShown' | 'changedFiles' | 'additions' | 'deletions'>;
  notes: readonly FindingNote[];
  jump?: DiffJump;
  visible: boolean;
}

/** The changed files drawn, with the findings and the place asked for that they are given. */
export function PullRequestFilesView({ details, notes, jump, visible }: PullRequestFilesViewProps) {
  const { files, filesShown, changedFiles, additions, deletions } = details;
  const target = jump && diffTarget(files, jump);
  const scrollNow = visible && jump !== undefined && !jump.shown;
  const missed = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!scrollNow) return;
    // The file's own effect has scrolled to it by now; a file that isn't here has only the line saying so.
    missed.current?.scrollIntoView({ block: 'center' });
    diffJumpShown(jump!);
  }, [scrollNow, jump]);
  return (
    <section className="pr-section" aria-label="Files changed" data-testid="pr-files">
      <h4 className="pr-section-head">
        Files changed {changedFiles}
        <span className="pr-additions"> +{additions}</span>
        <span className="pr-deletions"> −{deletions}</span>
        {filesShown < changedFiles && <span className="pr-quiet"> · the first {filesShown} shown</span>}
      </h4>
      {jump !== undefined && target === undefined && (
        <p ref={missed} className="pr-quiet" role="status">
          {jump.file} isn’t among the files shown.
        </p>
      )}
      {files.map((file) => (
        <FileDiff
          key={file.path}
          file={file}
          notes={notes.filter(({ finding }) => diffTarget([file], finding) !== undefined)}
          jump={target?.path === file.path ? { place: jump!, row: target.row, scroll: scrollNow } : undefined}
        />
      ))}
    </section>
  );
}

function FileDiff({ file, notes, jump }: { file: PullRequestFile; notes: readonly FindingNote[]; jump?: { place: DiffPlace; row?: number; scroll: boolean } }) {
  const fold = useRef<HTMLDetailsElement>(null);
  const jumped = useRef<HTMLTableRowElement>(null);
  const scroll = jump?.scroll === true;
  const place = jump?.place;
  useEffect(() => {
    if (!scroll || fold.current === null) return;
    fold.current.open = true;
    if (jumped.current === null) fold.current.scrollIntoView({ block: 'start' });
    else jumped.current.scrollIntoView({ block: 'center' });
  }, [scroll, place]);
  const lines = file.patch === undefined ? [] : diffLines(file.patch);
  const rowOf = ({ finding }: FindingNote) => lineIndex(lines, finding.line);
  const unplaced = notes.filter((note) => rowOf(note) === undefined);
  return (
    <details ref={fold} className="pr-file" data-testid="pr-file" open={file.patch !== undefined && file.patch.length < OPEN_DIFF_LENGTH}>
      <summary className="pr-file-head">
        <span className="pr-file-path">{file.previousPath === undefined ? file.path : `${file.previousPath} → ${file.path}`}</span>
        <span className="pr-additions">+{file.additions}</span>
        <span className="pr-deletions">−{file.deletions}</span>
      </summary>
      {place?.line !== undefined && jump?.row === undefined && (
        <p className="pr-quiet pr-file-note" role="status">
          Line {place.line} isn’t in this diff.
        </p>
      )}
      {unplaced.map((note) => (
        <DiffFinding key={`${note.sessionId}/${note.finding.id}`} note={note} line={note.finding.line} />
      ))}
      {file.patch === undefined ? (
        <p className="pr-quiet pr-file-note">{file.patchTooLarge ? 'Too large to show here: open it on GitHub.' : 'No diff to show (a binary file, or one GitHub won’t show).'}</p>
      ) : (
        <table className="pr-diff" data-testid="pr-diff">
          <tbody>
            {lines.map((line, index) => {
              const here = notes.filter((note) => rowOf(note) === index);
              const isJump = jump?.row === index;
              return (
                <Fragment key={index}>
                  <tr ref={isJump ? jumped : undefined} data-kind={line.kind} data-finding={here.length === 0 ? undefined : SEVERITY_TONE[worst(here)]} data-jumped={isJump || undefined}>
                    <td className="pr-diff-number">{'old' in line ? line.old : ''}</td>
                    <td className="pr-diff-number">{'new' in line ? line.new : ''}</td>
                    <td className="pr-diff-text">
                      {line.kind === 'addition' ? '+' : line.kind === 'deletion' ? '-' : line.kind === 'context' ? ' ' : ''}
                      {line.text}
                    </td>
                  </tr>
                  {here.length > 0 && (
                    <tr className="pr-diff-findings">
                      <td colSpan={3}>
                        {here.map((note) => (
                          <DiffFinding key={`${note.sessionId}/${note.finding.id}`} note={note} />
                        ))}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </details>
  );
}

/** The most serious of the findings on one line, whose colour the line takes. */
const worst = (notes: readonly FindingNote[]) => FINDING_SEVERITIES.find((severity) => notes.some(({ finding }) => finding.severity === severity))!;

/** A finding under its line of the diff, or over the diff with its `line` when that isn't in it. */
function DiffFinding({ note: { finding, from, olderCommit, newerCommit }, line }: { note: FindingNote; line?: number }) {
  return (
    <p className="pr-diff-finding" data-tone={SEVERITY_TONE[finding.severity]} data-testid="pr-diff-finding">
      <strong>{SEVERITY_LABEL[finding.severity]}</strong> · from {from} · {olderCommit !== undefined && `on an older commit, ${shortCommit(olderCommit)} · `}
      {newerCommit !== undefined && `on ${shortCommit(newerCommit)}, which this diff may be older than · `}
      {line !== undefined && `line ${line} · `}
      {finding.title}
    </p>
  );
}
