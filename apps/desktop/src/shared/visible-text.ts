/**
 * Characters that draw as nothing, as a plain space, or that reorder the text round them: control and format characters
 * (the direction marks among them), line separators, unusual spaces and blanks. A newline and a tab stay as they are.
 * The daemon's own lists are narrower, as they strip or refuse; this covers them all.
 */
const UNSEEN = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/** `text` with each character nobody could see written out, "⟨U+202E⟩", so what is read is what runs. */
export const visibleText = (text: string): string =>
  text.replace(UNSEEN, (character) => `⟨U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`);
