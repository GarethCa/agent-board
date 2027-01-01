import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FileText } from 'lucide-react';
import type { Agent, DocumentContent, DocumentSummary } from '@agent-board/daemon/protocol';
import type { WebTabKey } from '../../../preload/api';
import { errorMessage } from '../../../shared/errors';
import { binding, isActive, keyText, pressed } from '../keys/registry';
import { FindBar } from '../find/FindBar';
import { domFinder } from '../find/dom-find';
import { useFindKey } from '../find/use-find';
import { PlanPage } from '../plan/PlanTab';
import { Markdown } from '../session/Markdown';
import { documentSurfaceOf } from '../session/tabs';
import { Button, ErrorText, Segmented, Tag, Textarea, type SegmentedOption } from '../ui';
import { useAction } from '../use-action';
import { ReadingView, type ReadingStatus } from './ReadingView';
import { ReadingWidthSwitch } from './ReadingWidthSwitch';
import { changedLineCount, docMeta, docTypeTag, editHint } from './doc-view';
import { useDraft } from './drafts';

const openLink = (url: string) => void window.agentBoard.trackers.openLink(url).catch(() => {});

type DocMode = 'read' | 'edit';

const MODES: readonly SegmentedOption<DocMode>[] = [
  { id: 'read', label: 'Read' },
  { id: 'edit', label: 'Edit' },
];

/** The document's text as its file holds it, read again whenever its version moves on, unless `paused` (editing). */
function useDocText(document: DocumentSummary, paused: boolean): { content: DocumentContent | undefined; problem: string | undefined } {
  const [content, setContent] = useState<DocumentContent>();
  const [problem, setProblem] = useState<string>();
  const { id, version } = document;
  useEffect(() => {
    if (paused) return;
    let current = true;
    window.agentBoard.asks.readDoc(id).then(
      (read) => {
        if (!current) return;
        setContent(read);
        setProblem(undefined);
      },
      (error: unknown) => current && setProblem(errorMessage(error)),
    );
    return () => {
      current = false;
    };
  }, [id, version, paused]);
  return { content, problem };
}

interface DocumentTabProps {
  agent: Agent;
  document: DocumentSummary;
  /** Whether its pane shows it, and its window shows its body. */
  visible: boolean;
  /** An HTML document's page took the keyboard: its pane is the window's focused one. */
  onFocus(): void;
  /** One of the window's pane keys pressed in an HTML document's page, for its pane; false for any other key. */
  onPaneKey(key: WebTabKey): boolean;
}

/**
 * The Document tab: a document an agent showed. Read renders it (Markdown as the PR tab renders a description; HTML in a
 * locked-down view of its own, view-only, with comments for the agent). Edit, for Markdown, splits it into its source
 * and the live render; ⌘S writes the file and tells the agent what changed, esc leaves Edit. While the user edits, the
 * view stops following the file; a version saved meanwhile is a banner, nothing lost. A changed draft outlives the
 * tab (drafts.ts): opened again, it is back in Edit with it.
 */
export function DocumentTab({ agent, document, visible, onFocus, onPaneKey }: DocumentTabProps) {
  const [draft, setDraft] = useDraft({ kind: 'document', sessionId: agent.sessionId, id: document.id });
  const [reading, setReading] = useState<ReadingStatus>();
  const editing = draft !== undefined;
  const mode: DocMode = editing ? 'edit' : 'read';
  const { content, problem } = useDocText(document, editing);
  const save = useAction();
  const source = useRef<HTMLTextAreaElement>(null);
  /** Edit was pressed here: its source takes the keyboard. A draft that is back with its tab leaves it where it is. */
  const pressedEdit = useRef(false);
  const markdown = document.format === 'markdown';
  const keepMine = useRef<HTMLButtonElement>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const finder = useMemo(() => domFinder(() => viewer.current?.querySelector('[data-testid="doc-body"]') ?? null), []);
  // Edit takes the text as read at the version the board knows: not a read from before a newer save landed.
  const current = content !== undefined && content.text !== null && content.version === document.version;
  // The file was saved again since this edit began: by the agent, or by the user elsewhere (a plan's file from its Plan
  // tab). This edit's own save is one too, until its answer is back.
  const byAgent = document.writtenBy === 'agent';
  const rewritten = editing && document.version > draft.base && (byAgent || !save.busy);

  const startEdit = useCallback(() => {
    if (!document.editable || content?.text == null || content.version !== document.version) return;
    pressedEdit.current = true;
    setDraft({ text: content.text, from: content.text, base: content.version });
  }, [content, document.editable, document.version, setDraft]);
  const leaveEdit = () => setDraft(undefined);
  /** Saves the draft; only Keep mine (`force`) writes over a version saved meanwhile, never Save or ⌘S. */
  const saveDraft = (force = false) => {
    if (draft === undefined) return;
    save.run(() => window.agentBoard.asks.saveDoc(document.id, draft.text, draft.base, force), leaveEdit);
  };
  const takeTheirs = () =>
    window.agentBoard.asks.readDoc(document.id).then(
      (read) => read.text !== null && setDraft({ text: read.text, from: read.text, base: read.version }),
      () => {},
    );
  useEffect(() => {
    if (editing && pressedEdit.current) source.current?.focus();
    pressedEdit.current = false;
  }, [editing]);

  const onEditKey = (event: KeyboardEvent<HTMLElement>) => {
    if (pressed('window.saveDoc', event)) {
      event.preventDefault();
      event.stopPropagation();
      // With a newer version up, ⌘S is not a choice between it and this edit: the banner asks for one.
      if (rewritten) keepMine.current?.focus();
      else saveDraft();
    } else if (event.key === 'Escape') {
      // The editor keeps its esc, whatever the key setting: the first esc leaves Edit (when the key is on), and only the
      // next reaches the board, which collapses an expanded tile, so an unsaved draft is never collapsed away.
      event.preventDefault();
      event.stopPropagation();
      if (pressed('window.leaveDocEdit', event)) leaveEdit();
    }
  };

  const changed = draft === undefined ? 0 : changedLineCount(draft.from, draft.text);
  const text = content?.text ?? null;
  // Markdown being read; an HTML document's page finds in itself (PlanPage).
  const find = useFindKey(() => viewer.current, visible && markdown && !editing && text !== null);
  const showsReading = markdown && !editing && text !== null;
  // Why the width control is off while no text is being read: it is for reading, and there is none to widen.
  const unreadable = problem !== undefined || content?.problem !== undefined;
  const widthOff = editing ? 'The text width is for reading: Read to change it' : text === null ? (unreadable ? 'The file can’t be shown, so there is no text to widen' : 'Reading it…') : undefined;
  return (
    <div className="doc-viewer" data-page-theme="match" ref={viewer} data-testid="document-view" data-mode={mode} data-format={document.format} data-unsaved={changed > 0 ? JSON.stringify(documentSurfaceOf(document)) : undefined}>
      <header className="doc-head">
        <div className="doc-title">
          <FileText aria-hidden />
          <h4>{document.title}</h4>
          <Tag mono>{docTypeTag(document.format)}</Tag>
          {markdown && <ReadingWidthSwitch fits={reading?.fits} off={widthOff} />}
        </div>
        <div className="doc-meta">
          {document.editable ? (
            <Segmented<DocMode> aria-label="Read or edit" value={mode} onChange={(next) => (next === 'edit' ? startEdit() : leaveEdit())} options={MODES} />
          ) : (
            <Tag title={markdown ? 'It is outside its agent’s worktree, so it is edited there' : undefined}>view only</Tag>
          )}
          <span className="review-meta" data-testid="doc-meta">
            {showsReading && reading && (
              <>
                <span className="read-left" data-testid="doc-time-left">
                  {reading.label}
                </span>
                {' · '}
              </>
            )}
            {docMeta(document, agent.name)} · <code>{document.path}</code>
          </span>
          {showsReading && reading?.scrolled && (
            <Button size="sm" variant="ghost" onClick={reading.toTop}>
              Back to the top
            </Button>
          )}
        </div>
      </header>
      {find.finding > 0 && <FindBar finder={finder} focusSignal={find.finding} onClose={find.close} />}
      {problem !== undefined && <ErrorText>{problem}</ErrorText>}
      {content?.problem !== undefined && <ErrorText>{`The file can’t be shown: ${content.problem}`}</ErrorText>}
      {editing ? (
        <>
          {rewritten && (
            <div className="doc-banner" role="alert" data-testid="doc-rewritten">
              <span>{byAgent ? `${agent.name} saved v${document.version} while you were editing.` : `You saved v${document.version} elsewhere since you began this edit.`}</span>
              <Button size="sm" onClick={() => void takeTheirs()}>
                {byAgent ? 'Take theirs' : `Take v${document.version}`}
              </Button>
              <Button ref={keepMine} size="sm" variant="primary" onClick={() => saveDraft(true)}>
                {byAgent ? 'Keep mine' : 'Keep this edit'}
              </Button>
            </div>
          )}
          <div className="doc-split" onKeyDown={onEditKey}>
            <Textarea
              ref={source}
              className="doc-source"
              aria-label={`Markdown of ${document.title}`}
              spellCheck={false}
              value={draft.text}
              onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            />
            <div className="doc-render doc-markdown" aria-label="Preview">
              <Markdown text={draft.text} variant="read" onOpenLink={openLink} />
            </div>
          </div>
          <footer className="doc-edit-bar" data-dirty={changed > 0 || undefined}>
            <span className="review-meta" data-testid="doc-edit-hint">
              {rewritten
                ? byAgent
                  ? 'Keep yours or take theirs to go on'
                  : `Keep this edit or take v${document.version} to go on`
                : editHint(changed, isActive(binding('window.saveDoc')) ? keyText('window.saveDoc') : undefined, isActive(binding('window.leaveDocEdit')) ? keyText('window.leaveDocEdit') : undefined)}
            </span>
            {save.error && <ErrorText>{save.error}</ErrorText>}
            <Button size="sm" onClick={leaveEdit}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={save.busy || changed === 0 || rewritten} onClick={() => saveDraft()}>
              Save
            </Button>
          </footer>
        </>
      ) : text === null ? (
        <p className="review-meta doc-reading">{content === undefined && problem === undefined ? 'Reading it…' : ''}</p>
      ) : markdown ? (
        <ReadingView
          key={document.path}
          text={text}
          title={document.title}
          path={document.path}
          onOpenLink={openLink}
          onStatus={setReading}
          testId="doc-body"
          current={current}
        />
      ) : (
        <>
          <PlanPage key={`${document.id}:${document.version}`} html={text} visible={visible} onFocus={onFocus} onPaneKey={onPaneKey} />
          <DocComments agent={agent} document={document} />
        </>
      )}
    </div>
  );
}

/** Comments on an HTML document, which can't be edited: sent to its agent as one message, typed at its prompt. */
function DocComments({ agent, document }: { agent: Agent; document: DocumentSummary }) {
  const [comments, setComments] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  const send = () =>
    run(
      () => window.agentBoard.asks.commentDoc(document.id, comments),
      () => {
        setComments('');
        setSent(true);
      },
    );
  return (
    <footer className="plan-decision doc-comments" data-testid="doc-comments">
      <Textarea
        className="plan-decision-comments"
        rows={2}
        aria-label={`Comments on ${document.title} for ${agent.name}`}
        placeholder="Comments for the agent…"
        value={comments}
        onChange={(event) => {
          setComments(event.target.value);
          setSent(false);
        }}
      />
      <div className="plan-decision-actions">
        {sent && <span className="review-meta">Sent: it reads them once its turn is over.</span>}
        <Button size="sm" variant="primary" disabled={busy || comments.trim() === ''} onClick={send}>
          Send comments
        </Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </footer>
  );
}
