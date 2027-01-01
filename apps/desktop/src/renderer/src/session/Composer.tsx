import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type FocusEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Paperclip, Plus, SquareSlash } from 'lucide-react';
import type { Agent } from '@agent-board/daemon/protocol';
import { ErrorText, IconButton, Kbd, Menu, Spinner, Textarea } from '../ui';
import { countingUse } from './agent-skills';
import { AttachmentRow } from './AttachmentRow';
import { attachmentsWait, attachmentTools, filesIn, pastedFiles } from './attachments';
import { agentAtWork } from './chat';
import { commandInTerminal, composerBlock, wakesAtText } from './composer-block';
import { composerKey } from './composer-input';
import { createMessageBox, messageBoxOf } from './message-box';
import { keyText } from '../keys/registry';
import type { ChatStyle } from './chat-style';
import { sendFromBox } from './send-from-box';
import { recordSending } from './sent-attachments';
import { sentMessages } from './sent-messages';
import { listBoxProps, SkillInk, SkillList, SkillListSays } from './SkillList';
import { SubagentRow } from './SubagentRow';
import { ledBy } from './skill-list';
import { useSkillList } from './use-skill-list';

interface ComposerProps {
  agent: Agent;
  /** What the empty field says while the agent can take a message: "Message <its name>…" by default. */
  placeholder?: string;
  /** Puts the caret in the field each time it changes to a number above 0. */
  focusRequest?: number;
  /** The chat colours the composer is drawn in, where they are the user's choice (an agent's window), not the app's. */
  chatTheme?: string;
  /** The chat's look, where it sits under a chat and is drawn as part of it. */
  look?: ChatStyle;
  /** It is a small box on the board, narrower than its list of skills. */
  compact?: boolean;
  /** Shows the agent's terminal in place of this box's chat, for the commands that only it shows. Undefined where there is none to show. */
  onShowTerminal: (() => void) | undefined;
  /** Shows the agent's terminal some other way, where `onShowTerminal` has none: for what a subagent asks that only it can answer. */
  onAnswerInTerminal?(): void;
  /** It is its agent's chat's own box: what it holds is kept for the next one drawn, as the chat changes side. */
  keeps?: boolean;
}

/**
 * Sends the agent a message, as the needs-you inbox answers it: typed at its prompt and submitted. It shows in the
 * chat at once, saying how it is getting on, until the transcript has it; a failure shows there, to retry. Enter sends;
 * Shift+Enter or Option+Enter make a new line, as in its terminal, and the lines reach it as one message. Images and
 * files picked with the +, pasted or dropped show above the words until they go: an image is kept where the agent can
 * read it, any other file stays where it is, and their paths follow the words, pasted as a terminal pastes a dropped
 * file. A / that starts the words lists the agent's skills and commands (`use-skill-list.ts`), as the + does.
 */
export function Composer({ agent, placeholder, focusRequest, chatTheme, look, compact, onShowTerminal, onAnswerInTerminal = onShowTerminal, keeps = false }: ComposerProps) {
  const [own] = useState(() => createMessageBox());
  const box = keeps ? messageBoxOf(agent.sessionId) : own;
  const { text, waking, wakeError, refused, notTyped } = useSyncExternalStore(box.subscribe, box.get, box.get);
  const setText = (words: string) => box.set({ text: words, notTyped: undefined, ...(words === '' && { refused: undefined }) });
  const store = box.attachments;
  const attachments = useSyncExternalStore(store.subscribe, store.get, store.get);
  /** Files are being dragged over the box. */
  const [over, setOver] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** The box's edge, which the list of skills lines up with. */
  const edge = useRef<HTMLDivElement>(null);
  const ink = useRef<HTMLDivElement>(null);
  const blocked = composerBlock(agent);
  // A done or exited agent takes a message too: sending wakes it (as Wake does), and the message waits until it is up.
  const wakes = blocked?.action === 'restart';
  const closed = blocked !== undefined && !wakes;
  const inTerminal = commandInTerminal(agent, attachments.length > 0, onShowTerminal);
  const skills = useSkillList({ of: agent.sessionId, harness: agent.harness, sends: true, offered: !closed, text, setText, field, inTerminal, notTyped: (command, why) => box.set({ refused: command, notTyped: why }) });
  const { view, led } = skills;
  // Each new request (⌘⇧M in the master's panel) puts the caret in the field.
  useEffect(() => {
    if (focusRequest !== undefined && focusRequest > 0) field.current?.focus();
  }, [focusRequest]);
  // Drawn with words kept from before, the caret goes after them.
  useLayoutEffect(() => {
    const end = field.current?.value.length ?? 0;
    if (end > 0) field.current?.setSelectionRange(end, end);
  }, []);
  useEffect(() => {
    if (box.get().notTyped !== undefined) box.set({ notTyped: undefined });
  }, [box]);
  /** The box holds just a command its terminal refused: sent as a message, it would be entered there, not left to the user. */
  const again = refused !== undefined && text.trim() === refused;
  /** Why the message can't go now, for the greyed Send to say. */
  const waits = waking ? 'Waking the agent…' : again && inTerminal === undefined ? `${refused} can't be typed in its terminal now` : (attachmentsWait(attachments) ?? (view?.typed === '' ? 'Pick one, or type its name' : text.trim() === '' && attachments.length === 0 ? 'Write a message first' : undefined));
  /** Sends what the box holds now, waking an ended agent first; anything typed or attached since stays. */
  const send = async () => {
    if (closed || waits !== undefined) return;
    if (again) return skills.go(refused);
    const { sessionId } = agent;
    const midTurn = !wakes && agentAtWork(agent);
    box.set({ waking: wakes, wakeError: undefined });
    const problem = await sendFromBox(text, attachments, {
      wake: wakes ? () => window.agentBoard.agents.restart(sessionId, false) : undefined,
      attached: store.get,
      send: (message, paths, shown) => void recordSending(sessionId, shown, (kept) => countingUse(ledBy(message, skills.entries ?? [])?.name, sentMessages.send(sessionId, message, paths, midTurn, kept))),
      taken: (gone) => {
        if (box.get().text === text) setText('');
        store.remove(gone.map((each) => each.id));
      },
    });
    box.set({ waking: false, wakeError: problem });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (skills.takes(event)) return event.preventDefault();
    const action = composerKey(event.nativeEvent);
    if (action === undefined) return;
    event.preventDefault();
    // Return held from a button that gave the keyboard back here, as a subagent's box does, sends nothing.
    if (action === 'send') return event.repeat ? undefined : void send();
    const area = event.currentTarget;
    area.setRangeText('\n', area.selectionStart, area.selectionEnd, 'end');
    setText(area.value);
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedFiles(event.clipboardData, attachmentTools.pathOf);
    if (files.length === 0) return;
    event.preventDefault();
    store.add(files);
  };
  /** The keyboard going elsewhere shuts the list; another app coming forward doesn't. */
  const onBlur = (event: FocusEvent<HTMLTextAreaElement>) => {
    const to = event.relatedTarget;
    if (document.hasFocus() && to?.closest('.skill-pop') == null && !edge.current?.contains(to)) view?.onClose();
  };
  /**
   * Files dragged over the box are its own, so the board, a sheet or a terminal behind it never takes them and the
   * window never opens them; a box that can't take a message refuses them.
   */
  const onDrag = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = closed ? 'none' : 'copy';
    setOver(event.type !== 'drop');
    if (event.type !== 'drop' || closed) return;
    store.add(filesIn(event.dataTransfer));
    field.current?.focus();
  };
  // Each takes away the button pressed, so the keyboard goes to the field.
  const remove = (id: number) => {
    store.remove([id]);
    field.current?.focus();
  };
  const retry = (id: number) => {
    store.retry(id);
    field.current?.focus();
  };
  const robots = <SubagentRow key={agent.sessionId} agent={agent} text={text} skillsOpen={view !== undefined} chatTheme={chatTheme} onTile={compact === true} onShowTerminal={onAnswerInTerminal} />;
  return (
    <form
      className="composer"
      data-page-theme={chatTheme}
      data-chat-look={look}
      onDragEnter={onDrag}
      onDragOver={onDrag}
      onDrop={onDrag}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div ref={edge} className="composer-field" data-over={(over && !closed) || undefined}>
        <AttachmentRow attachments={attachments} onRemove={remove} onRetry={retry} />
        <div className="composer-row">
          {!closed && (
            <>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                data-testid="composer-files"
                onChange={(event) => {
                  store.add([...(event.target.files ?? [])].map((file) => ({ file })));
                  // Empty again, so that picking the same file later is a change too.
                  event.target.value = '';
                  field.current?.focus();
                }}
              />
              <Menu
                side="top"
                entries={[
                  { label: 'Add images or files', icon: <Paperclip />, onSelect: () => picker.current?.click() },
                  { label: 'Use a skill or command', icon: <SquareSlash />, shortcut: '/', onSelect: skills.open },
                ]}
                onCloseFocus={(event) => {
                  event.preventDefault();
                  field.current?.focus();
                }}
              >
                <IconButton className="composer-act composer-add" icon={<Plus />} aria-label="Add files, or use a skill" tooltip="Add files, or use a skill" />
              </Menu>
            </>
          )}
          <div className="composer-type">
            {led !== undefined && <SkillInk ref={ink} className="composer-input" text={text} led={led} />}
            <Textarea
              ref={field}
              className="composer-input"
              aria-label="Message to the agent"
              placeholder={blocked?.reason ?? wakesAtText(agent) ?? placeholder ?? `Message ${agent.name}…`}
              rows={1}
              value={text}
              disabled={closed}
              onChange={(event) => {
                skills.changed(event.target.value, /^insertFrom(Paste|Drop)/.test((event.nativeEvent as InputEvent).inputType));
                setText(event.target.value);
              }}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onBlur={onBlur}
              onScroll={(event) => ink.current?.scrollTo({ top: event.currentTarget.scrollTop })}
              {...(!closed && listBoxProps(view))}
            />
          </div>
          {!closed && (
            <IconButton
              type="submit"
              className="composer-act composer-send"
              variant="primary"
              icon={waking ? <Spinner /> : <ArrowUp />}
              aria-label="Send"
              aria-busy={waking || undefined}
              // Not `disabled`, which would keep its tooltip from saying why.
              aria-disabled={waits !== undefined || undefined}
              tooltip={
                waits ?? (
                  <>
                    Send
                    <Kbd>{keyText('window.send')}</Kbd>
                    New line
                    <Kbd>{keyText('window.newLine')}</Kbd>
                  </>
                )
              }
            />
          )}
        </div>
        {!compact && robots}
      </div>
      {/* From a small box on a tile they stand on the tile's own edge. */}
      {compact && robots}
      {!closed && <SkillListSays view={view} />}
      {view !== undefined && <SkillList view={view} field={edge} box={field} compact={compact} />}
      {notTyped !== undefined && <ErrorText className="composer-error">{notTyped}</ErrorText>}
      {wakes && wakeError && <ErrorText className="composer-error">{wakeError}</ErrorText>}
    </form>
  );
}
