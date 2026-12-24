/** `css` with nothing in it that loads anything: an address stays only if it names a part of the same picture (`#…`). */
export function quietCss(css: string): string {
  const quiet = css
    // An escape could spell any of the words below.
    .replaceAll('\\', '')
    .replace(/@import[^;]*(;|$)/gi, '')
    .replace(/url\(\s*(?!["']?#)[^)]*\)?/gi, 'none')
    .replace(/(?:-webkit-)?image-set\([^;}]*/gi, 'none')
    .replace(/\bsrc\([^;}]*/gi, 'none');
  // What stood on either side of a part taken out may spell another. Each time round leaves less, so it ends.
  return quiet === css ? css : quietCss(quiet);
}
