// Turning a whiteboard's Mermaid block into shapes and back, and deleting them, as others may be changing the block or its
// shapes: what of theirs stays, and what is said of it. No React here, so it is unit-tested.
import type { WhiteboardChanged, WhiteboardItem } from '@agent-board/daemon/protocol';
import { opensAsDiagram } from '@agent-board/daemon/mermaid';
import { errorMessage } from '../../../shared/errors';
import { skippedNotice } from '../board/editing/clipboard';
import { backToBlock, removalOf, shapesFrom, standIns, stillShapes } from './mermaid-shapes';
import { authorName } from './sections';
import type { SheetEditing, SheetNews } from './sheet-editing';

interface ConvertingOptions {
  editing: Pick<SheetEditing, 'items' | 'write' | 'settled' | 'hasRefused'>;
  say(news: SheetNews): void;
  /** Selects `ids`, and gives the keys back to the sheet. */
  pick(ids: readonly string[]): void;
}

const IS_BACK = 'The Mermaid diagram is back in place of its shapes. Press Delete to remove it too.';

/** The shapes someone else made or changed that still stand in for one of `blocks`. */
const leftBy = ({ kept, others }: WhiteboardChanged, blocks: readonly string[]): WhiteboardItem[] => {
  const items = [...kept, ...others].flatMap(({ item }) => item ?? []);
  return blocks.flatMap((block) => standIns(items, block));
};

export function createConverting({ editing, say, pick }: ConvertingOptions) {
  const converting = new Set<string>();
  const block = (id: string) => editing.items().find((item) => item.id === id);
  const note = (id: string, message: string) => say({ tone: 'info', about: `converted:${id}`, message });

  /** `source` as shapes in `from`'s place; undefined, and why is said, when there are none to make. */
  const shapes = (from: WhiteboardItem, source: string) => {
    try {
      const made = shapesFrom({ ...from, data: { ...from.data, source } });
      if (made === undefined) {
        note(from.id, opensAsDiagram(source) ? 'This diagram could not be read as shapes, so it stays a Mermaid block.' : 'Only flowcharts and class diagrams can be turned into shapes, so this one stays a Mermaid block.');
      }
      return made;
    } catch (error) {
      return void say({ tone: 'error', about: `converted:${from.id}`, message: `This can’t be turned into shapes: ${errorMessage(error)}.` });
    }
  };

  const changedBy = (who: string) => `${who} changed this diagram meanwhile, so it was not turned into shapes.`;
  const convertedBy = (who: string) => `${who} had already turned this diagram into shapes.`;

  const convert = async (id: string, source: string, endTyping?: () => void) => {
    const was = block(id);
    if (was === undefined || shapes(was, source) === undefined) return;
    // What is still being typed is saved first, on its own: undone, the shapes go and the words stay.
    endTyping?.();
    await editing.settled();
    const now = block(id);
    if (now === undefined) return;
    const [theirs] = standIns(editing.items(), id);
    if (theirs !== undefined) return note(id, convertedBy(authorName(theirs.madeBy)));
    if (now.data['source'] !== source) {
      // Refused, that is said already, with the offer to save it after all.
      if (!editing.hasRefused(id)) note(id, changedBy(authorName(now.changedBy)));
      return;
    }
    const made = shapes(now, source);
    if (made === undefined) return;
    editing.write(made.ops, undefined, {
      clash: (message) => {
        const [, who = 'Someone else', did] = /^(?:step \d+: )?(.*?) (made shapes from|changed the source of|removed shapes made from) item /.exec(message) ?? [];
        return did === 'made shapes from' ? convertedBy(who) : changedBy(who);
      },
    });
    pick(made.ops.map((op) => op.id));
    if (made.skipped.length > 0) note(id, skippedNotice(made.skipped));
  };

  return {
    /**
     * Puts shapes in place of Mermaid block `id`, whose source reads `source` on the sheet, all selected. `endTyping` saves what
     * is being typed in it. None are made, and that is said, when they can't be, or when someone else changed it meanwhile.
     */
    async convert(id: string, source: string, endTyping?: () => void): Promise<void> {
      if (converting.has(id)) return;
      converting.add(id);
      try {
        await convert(id, source, endTyping);
      } finally {
        converting.delete(id);
      }
    },
    /** Puts Mermaid block `id` back in place of its shapes. */
    back(id: string): void {
      editing.write(backToBlock(editing.items(), id), undefined, {
        tell: (changed) => {
          const left = leftBy(changed, [id]);
          if (left.length > 0) note(id, stillShapes(left));
          return left.length > 0;
        },
      });
      pick([id]);
    },
    /** Deletes `ids`. A Mermaid block whose last shapes go is there again, picked: only a delete of its own takes its source. */
    remove(ids: readonly string[]): void {
      const { ops, emptied } = removalOf(editing.items(), ids);
      const [first] = emptied;
      if (first === undefined) return editing.write(ops);
      editing.write(ops, undefined, {
        tell: (changed) => {
          const left = leftBy(changed, emptied);
          note(first, left.length > 0 ? stillShapes(left) : IS_BACK);
          return changed.kept.every((each) => left.some((item) => item.id === each.id));
        },
      });
      pick(emptied);
    },
    /** Typing in `id` has ended. It was drawn as a block until now, even with shapes an agent made in its place. */
    typingEnded(id: string): void {
      const theirs = standIns(editing.items(), id).find(({ madeBy }) => madeBy.kind === 'agent');
      if (theirs !== undefined && block(id)?.kind === 'mermaid') note(id, `${authorName(theirs.madeBy)} turned this diagram into shapes while you typed. Back to Mermaid shows its source again.`);
    },
  };
}

