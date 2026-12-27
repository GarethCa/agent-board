/** The first of `name`'s names, counting up from `from`, that isn't in `taken`. */
export function firstFree(taken: ReadonlySet<string>, name: (n: number) => string, from = 2): string {
  let n = from;
  while (taken.has(name(n))) n += 1;
  return name(n);
}
