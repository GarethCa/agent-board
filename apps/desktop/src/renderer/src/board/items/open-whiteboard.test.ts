import { describe, expect, it } from 'vitest';
import { escIsTheSheets } from './open-whiteboard';

/** What has the focus: in a sheet with something to leave (`busy`) or nothing, or outside it, and maybe a text field. */
const focus = ({ sheet, field = false }: { sheet?: 'busy' | 'idle'; field?: boolean }) =>
  ({
    matches: () => field,
    closest: () => (sheet === undefined ? null : { querySelector: () => (sheet === 'busy' ? {} : null) }),
  }) as unknown as Element;

describe("Esc in a whiteboard's pop-up", () => {
  it('is the sheet’s while it has something to leave, or a text is typed in', () => {
    expect(escIsTheSheets(focus({ sheet: 'busy' }))).toBe(true);
    expect(escIsTheSheets(focus({ sheet: 'idle', field: true }))).toBe(true);
  });

  it('closes the pop-up once the sheet has nothing to leave', () => {
    expect(escIsTheSheets(focus({ sheet: 'idle' }))).toBe(false);
  });

  it('closes the pop-up from its header, or with nothing focused', () => {
    expect(escIsTheSheets(focus({}))).toBe(false);
    expect(escIsTheSheets(null)).toBe(false);
  });
});
