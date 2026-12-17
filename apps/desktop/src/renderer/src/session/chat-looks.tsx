// The chat's looks: one entry here and one block in `chat-looks.css` each. A look restyles the items every chat
// draws (`ChatStream.tsx`, or a turn at a time in `ChatTurns.tsx`), and says here what it words or places its own way.

import type { ChatStyle } from './chat-style';
import type { RunSummary } from './run-summary';

export interface ChatLook {
  name: string;
  /** What it is like, under its preview in Settings. */
  about: string;
  /** How a folded run of calls is worded. */
  runs: keyof Pick<RunSummary, 'sentence' | 'short'>;
  /**
   * Where the agent's work goes: between its words, in a margin beside them, in one line at the foot of each turn, or as
   * a card per call, thinking and live state between its words (`CardItem`, the chat as it was before 0.12).
   */
  work: 'stream' | 'margin' | 'foot' | 'cards';
  /** Whose name is over what they say: both sides' in each turn, or the user's over a message too long to be a heading. */
  names?: 'turns' | 'long';
  /** What its message box says in place of "Message <agent>…". */
  placeholder?: string;
  /** Where the line saying what the agent is doing sits: at the end of the stream, or held over the message box. */
  doing: 'stream' | 'box';
  preview: readonly Mark[];
}

/** One bar of a preview: where, how big, what it stands for and how round. */
type Mark = readonly [x: number, y: number, width: number, height: number, part?: 'text' | 'head' | 'quiet' | 'you' | 'field' | 'table', round?: number];

export const CHAT_LOOKS: Record<ChatStyle, ChatLook> = {
  column: {
    name: 'Column',
    about: 'One centred column with plenty of air. Work folds to a quiet line between paragraphs.',
    runs: 'sentence',
    work: 'stream',
    doing: 'stream',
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
  notes: {
    name: 'Side notes',
    about: 'The reply on the left, and what the agent did beside it in a margin.',
    runs: 'sentence',
    work: 'margin',
    names: 'turns',
    doing: 'stream',
    preview: [
      [22, 12, 176, 13, 'you', 2],
      [22, 35, 48, 5, 'head'],
      [22, 46, 106, 3],
      [22, 53, 100, 3],
      [22, 60, 82, 3],
      ...[44, 34, 40, 28].flatMap((width, row): Mark[] => {
        const y = 35 + row * 8;
        return [
          [144, y - 0.5, 4, 4, 'quiet', 2],
          [152, y, width, 3, 'quiet'],
        ];
      }),
      [22, 74, 176, 1, 'text', 0],
      [22, 84, 176, 0.8, 'quiet', 0],
      [22, 94, 176, 0.8, 'quiet', 0],
      [22, 104, 176, 1, 'text', 0],
      [22, 117, 106, 13, 'field', 2],
    ],
  },
  compact: {
    name: 'Compact',
    about: 'A dense log with times down the side, and the live state held over the message box.',
    runs: 'short',
    work: 'stream',
    doing: 'box',
    preview: [
      [0, 8, 220, 10, 'you', 0],
      ...[120, 168, 150, 96, 60, 172, 140, 178, 178, 178, 120, 84].flatMap((width, row): Mark[] => {
        const y = [11, 22, 29, 36, 43, 53, 60, 70, 77, 84, 91, 101][row]!;
        return [
          [8, y, 12, 2.5, 'quiet'],
          [28, y, width, 2.5, row === 4 || row === 11 ? 'head' : row === 1 || row === 6 ? 'quiet' : 'text'],
        ];
      }),
      [0, 112, 220, 9, 'field', 0],
      [8, 115, 60, 2.5, 'quiet'],
      [8, 127, 90, 2.5, 'quiet'],
    ],
  },
  document: {
    name: 'Document',
    about: 'Reads like a page. Your question is the heading, and the work is tucked under the answer.',
    runs: 'sentence',
    work: 'foot',
    names: 'long',
    placeholder: 'Ask a follow-up…',
    doing: 'stream',
    preview: [
      [50, 12, 112, 8, 'head'],
      [50, 24, 66, 8, 'head'],
      [50, 42, 120, 4],
      [50, 50, 116, 4],
      [50, 58, 120, 4],
      [50, 66, 74, 4],
      [30, 79, 160, 1, 'text', 0],
      [30, 88, 160, 0.8, 'quiet', 0],
      [30, 97, 160, 1, 'text', 0],
      [50, 107, 64, 3, 'quiet'],
      [50, 120, 120, 0.8, 'text', 0],
      [50, 126, 44, 4, 'quiet'],
    ],
  },
  cards: {
    name: 'Cards',
    about: 'The chat as it was before 0.12: each call, thought and question a card between the messages.',
    runs: 'sentence',
    work: 'cards',
    doing: 'stream',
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
