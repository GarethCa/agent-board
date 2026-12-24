import { USAGE_LEVEL_RANGE } from '@agent-board/daemon/protocol';

/** The level typed in a field: a whole percent Settings takes, null (off) when it is empty; else undefined. */
export function levelFrom(text: string): number | null | undefined {
  const trimmed = text.trim().replace(/\s*%$/, '');
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const level = Number(trimmed);
  return level >= USAGE_LEVEL_RANGE.min && level <= USAGE_LEVEL_RANGE.max ? level : undefined;
}
