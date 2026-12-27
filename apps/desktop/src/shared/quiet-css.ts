/** `css` with what loads taken out in one pass: what is left on either side may spell another. */
const quieter = (css: string): string =>
  css
    // An escape could spell any of the words below.
    .replaceAll('\\', '')
    .replace(/@import[^;]*(;|$)/gi, '')
    .replace(/url\(\s*(?!["']?#)[^)]*\)?/gi, 'none')
    .replace(/(?:-webkit-)?image-set\([^;}]*/gi, 'none')
    .replace(/\bsrc\([^;}]*/gi, 'none');

/** Whether nothing in `css` loads anything: an address may only name a part of the same picture (`#…`). */
export const isQuietCss = (css: string): boolean => quieter(css) === css;

/** `css` with nothing in it that loads anything. Each time round leaves less, so it ends. */
export function quietCss(css: string): string {
  const quiet = quieter(css);
  return quiet === css ? css : quietCss(quiet);
}
