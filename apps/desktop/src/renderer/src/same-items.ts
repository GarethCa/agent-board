/** Whether two lists hold the very same items, in the same order: then nothing has changed. */
export const sameItems = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((item, index) => item === b[index]);
