import { createContext, useContext } from 'react';
import { Kbd } from '../ui';

/** Whether a request is drawn as a triage card, where its answers are on keys 1, 2 and 3. */
export const OnCard = createContext(false);

/**
 * The key an answer is on, inside a triage card: none in the list, whose rows keep their own keys. The answer's button
 * carries `data-answer` with the same number, which the card's keys press.
 */
export function AnswerKey({ n }: { n: number }) {
  return useContext(OnCard) ? <Kbd aria-hidden>{n}</Kbd> : null;
}
