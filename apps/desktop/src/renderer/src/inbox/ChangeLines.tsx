import { memo } from 'react';
import type { ChangeLine } from '../../../shared/asked-change';
import { visibleText } from '../../../shared/visible-text';

const SIGNS = { added: '+', removed: '-', kept: ' ' } as const;

/**
 * A change's lines as a diff. The sign of each has an element, and so a column, of its own, and hidden characters are
 * written out, so nothing in a file can pass for a line of another kind or for the app's own words. `asIs`, for a change
 * already made, with nothing left to decide, leaves the text as it is.
 */
export const ChangeLines = memo(function ChangeLines({ lines, asIs = false }: { lines: readonly ChangeLine[]; asIs?: boolean }) {
  return lines.map(({ kind, text }, index) => (
    <span key={index} className={`chat-diff-${kind}`}>
      {kind !== 'mark' && kind !== 'note' && (
        <>
          <span className="chat-diff-sign">{SIGNS[kind]}</span>{' '}
        </>
      )}
      {asIs ? text : visibleText(text)}
      {'\n'}
    </span>
  ));
});
