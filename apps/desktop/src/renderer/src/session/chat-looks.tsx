// The chat's looks: one entry here and one block in `chat-looks.css` each. A look restyles the items every chat
// draws (`ChatStream.tsx`, as a row of chips in `ChatChips.tsx`, ruled in `ChatRuled.tsx`, or a turn at a time in
// `ChatTurns.tsx`), and says here where it puts the agent's work.

import type { ChatStyle } from './chat-style';

export interface ChatLook {
  name: string;
  /** What it is like, under its preview in Settings. */
  about: string;
  /**
   * Where the agent's work goes: folded to a line between its words, as its own small lines hung off a rule between them
   * (`RuledStream`), as a row of small chips between them (`ChipsStream`), in one summary at the top of each turn, or as
   * a card per call, thinking and live state between them (`CardItem`, the chat as it was before 0.12).
   */
  work: 'stream' | 'ruled' | 'chips' | 'top' | 'cards';
  preview: readonly Mark[];
}

/** One bar of a preview: where, how big, what it stands for and how round. */
type Mark = readonly [x: number, y: number, width: number, height: number, part?: 'text' | 'head' | 'quiet' | 'rule' | 'you' | 'field' | 'table', round?: number];

/** A run of actions in a ruled look's preview: a rule down its left, and a small line for each, starting at `y`. */
const ruledRun = (y: number, widths: readonly number[], rule: 'quiet' | 'rule'): Mark[] => [
  [62, y - 1.5, 1.5, widths.length * 6 + 1, rule, 0],
  ...widths.map((width, row): Mark => [67, y + row * 6, width, 2.5, 'quiet']),
];

export const CHAT_LOOKS: Record<ChatStyle, ChatLook> = {
  column: {
    name: 'Column',
    about: 'One centred column with plenty of air. Work folds to a quiet line between paragraphs.',
    work: 'stream',
    preview: [
      [98, 12, 60, 16, 'you', 6],
      [62, 38, 40, 3, 'quiet'],
      [62, 48, 52, 5, 'head'],
      [62, 59, 96, 3],
      [62, 66, 90, 3],
      [62, 73, 70, 3],
      [62.5, 82.5, 95, 24, 'table', 3],
      [62, 90, 96, 0.8, 'quiet', 0],
      [62, 98, 96, 0.8, 'quiet', 0],
      [62, 117, 96, 13, 'field', 6],
    ],
  },
  thread: {
    name: 'Thread',
    about: 'Each run of actions hangs off a thin grey rule, its lines small and muted just inside the text.',
    work: 'ruled',
    preview: [
      [98, 12, 60, 16, 'you', 6],
      [62, 38, 96, 3],
      [62, 45, 80, 3],
      ...ruledRun(55, [70, 56, 84], 'quiet'),
      [62, 80, 96, 3],
      [62, 87, 88, 3],
      ...ruledRun(97, [62, 48], 'quiet'),
      [62, 117, 96, 13, 'field', 6],
    ],
  },
  hover: {
    name: 'Hover',
    about: 'A faint rule in the margin and quiet lines. Point at a run of actions to light it up with its results and times.',
    work: 'ruled',
    preview: [
      [98, 12, 60, 16, 'you', 6],
      [62, 38, 96, 3],
      [62, 45, 80, 3],
      ...ruledRun(55, [56, 44, 64], 'rule'),
      [62, 80, 96, 3],
      [62, 87, 88, 3],
      ...ruledRun(97, [50, 38], 'rule'),
      [62, 117, 96, 13, 'field', 6],
    ],
  },
  chips: {
    name: 'Chips',
    about: 'Each thing the agent did is a small muted chip, a run of them one row. Click a chip to see what it did.',
    work: 'chips',
    preview: [
      [98, 12, 60, 16, 'you', 6],
      [62, 38, 96, 3],
      [62, 45, 80, 3],
      ...[22, 30, 18, 26].map((width, index, all): Mark => [62 + all.slice(0, index).reduce((sum, each) => sum + each + 3, 0), 55, width, 7, 'quiet', 2]),
      [62, 70, 96, 3],
      [62, 77, 88, 3],
      [62, 84, 60, 3],
      ...[28, 20].map((width, index): Mark => [62 + index * 31, 94, width, 7, 'quiet', 2]),
      [62, 108, 72, 3],
      [62, 117, 96, 13, 'field', 6],
    ],
  },
  folded: {
    name: 'Folded',
    about: "All of a reply's work folds into one summary at its top, counting its steps and failures. It opens to the full list.",
    work: 'top',
    preview: [
      [98, 12, 60, 16, 'you', 6],
      [62, 36, 76, 9, 'quiet', 4.5],
      [62, 53, 96, 3],
      [62, 60, 90, 3],
      [62, 67, 70, 3],
      [62, 79, 96, 3],
      [62, 86, 84, 3],
      [62, 93, 92, 3],
      [62, 100, 50, 3],
      [62, 117, 96, 13, 'field', 6],
    ],
  },
  cards: {
    name: 'Cards',
    about: 'The chat as it was before 0.12: each call, thought and question a card between the messages.',
    work: 'cards',
    preview: [
      [110, 10, 100, 14, 'you', 4],
      [10, 32, 8, 8, 'head', 4],
      [26, 33, 120, 3],
      [26, 40, 96, 3],
      ...[0, 1, 2].map((row): Mark => [26, 50 + row * 13, 184, 10, 'field', 2]),
      [26, 91, 140, 3],
      [26, 98, 110, 3],
      [26, 108, 184, 10, 'field', 2],
      [10, 124, 200, 10, 'field', 4],
    ],
  },
};

/** A look drawn small, for picking it by eye. */
export function LookPreview({ look }: { look: ChatStyle }) {
  return (
    <svg className="chat-look-preview" viewBox="0 0 220 138" preserveAspectRatio="xMidYMid slice" aria-hidden>
      {CHAT_LOOKS[look].preview.map(([x, y, width, height, part = 'text', round = 1.5], index) => (
        <rect key={index} x={x} y={y} width={width} height={height} rx={round} data-part={part} />
      ))}
    </svg>
  );
}
