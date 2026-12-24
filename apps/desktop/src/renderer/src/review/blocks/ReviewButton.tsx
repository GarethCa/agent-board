import type { ReviewButton as ReviewButtonData } from '@agent-board/daemon/protocol';
import { CircleAlert, CircleCheck, CircleDashed } from 'lucide-react';

/**
 * Where a button's press has got to: not pressed; sent and waiting for the agent's answer; queued while the agent is
 * mid-turn; answered (`ok` or not, in the agent's words); no answer after the agent's turn ended; or off, with why.
 */
export type ReviewButtonState =
  | { kind: 'idle' }
  | { kind: 'sent' }
  | { kind: 'queued' }
  | { kind: 'replied'; ok: boolean; reply: string }
  | { kind: 'no-answer' }
  | { kind: 'off'; reason: string };

const IDLE: ReviewButtonState = { kind: 'idle' };

/**
 * A press of an idle or unanswered button: its id, the finding it sits on (none at a tab's foot), and the button itself,
 * so the caller can ask first when `confirm` says to without looking it up again.
 */
export type ReviewPress = (buttonId: string, findingId: string | undefined, button: ReviewButtonData) => void;

/**
 * One of the agent's buttons: its label until it is pressed, then what the press has come to. Pressable while idle,
 * and again once an answer is missing; never while one is on its way.
 */
export function ReviewButton({ button, state = IDLE, findingId, onPress }: { button: ReviewButtonData; state?: ReviewButtonState; findingId?: string; onPress: ReviewPress }) {
  const press = () => onPress(button.id, findingId, button);
  switch (state.kind) {
    case 'idle':
      return (
        <button type="button" className="review-block-button" data-primary={button.primary || undefined} onClick={press}>
          {button.label}
        </button>
      );
    case 'sent':
      return (
        <span className="review-block-button-state" data-state="sent" role="status" title={`${button.label}: sent, waiting for the agent`} aria-label={`${button.label}: sent, waiting for the agent`}>
          <CircleDashed className="review-block-button-icon" aria-hidden />
          {button.label} · sent
        </span>
      );
    case 'queued':
      return (
        <span className="review-block-button-state" data-state="queued" role="status" title={`${button.label}: queued until the agent's turn ends`} aria-label={`${button.label}: queued until the agent's turn ends`}>
          <CircleDashed className="review-block-button-icon" aria-hidden />
          {button.label} · queued
        </span>
      );
    case 'replied': {
      const Icon = state.ok ? CircleCheck : CircleAlert;
      return (
        <span className="review-block-button-state" data-state={state.ok ? 'ok' : 'not-ok'} data-tone={state.ok ? 'success' : 'waiting'} role="status" title={`${button.label}: ${state.reply}`}>
          <Icon className="review-block-button-icon" aria-hidden />
          {state.reply}
        </span>
      );
    }
    case 'no-answer':
      return (
        <button type="button" className="review-block-button review-block-button-state" data-state="no-answer" data-tone="waiting" title={`${button.label}: the agent ended its turn without an answer. Press to send it again.`} onClick={press}>
          No answer yet · {button.label}
        </button>
      );
    case 'off':
      return (
        <button type="button" className="review-block-button" data-state="off" disabled title={state.reason}>
          {button.label}
        </button>
      );
  }
}

/** A row of the agent's buttons: on a finding, or at a tab's foot. */
export function ReviewButtons({ buttons, states, findingId, onPress }: { buttons: readonly ReviewButtonData[]; states?: Readonly<Record<string, ReviewButtonState>>; findingId?: string; onPress: ReviewPress }) {
  if (buttons.length === 0) return null;
  return (
    <div className="review-block-buttons">
      {buttons.map((button) => (
        <ReviewButton key={button.id} button={button} state={states?.[button.id]} findingId={findingId} onPress={onPress} />
      ))}
    </div>
  );
}
