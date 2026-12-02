/**
 * What the New agent sheet starts: a huddle (an agent with its own small board, as every new agent is by default, a
 * role or not), a plain agent (a plain tile), or a crew from a prefab.
 */
export type SheetKind = 'huddle' | 'plain' | 'crew';

/** The sheet's kinds, in order: Crew only where a crew can start (not for an agent started from an issue or a name). */
export const kindOptions = (crewable: boolean): { id: SheetKind; label: string }[] => [
  { id: 'huddle', label: 'Huddle' },
  { id: 'plain', label: 'Plain agent' },
  ...(crewable ? [{ id: 'crew' as const, label: 'Crew' }] : []),
];

/** The kind the sheet opens on, from what it kept: Crew for someone who last started one, else Huddle. A plain pick is never kept. */
export const rememberedKindFrom = (stored: string | null): SheetKind => (stored === 'crew' ? 'crew' : 'huddle');

/** What the sheet keeps once it starts an agent picked as `kind`: Crew, or else Huddle, so it never opens on Plain agent. */
export const kindToRemember = (kind: SheetKind): SheetKind => (kind === 'crew' ? 'crew' : 'huddle');

/** What the sheet adds to the start of an agent picked as `kind`: a huddle's chat under Huddle, whatever its role, else nothing, for a plain tile. */
export const huddleParams = (kind: SheetKind): { huddleChat?: true } => (kind === 'huddle' ? { huddleChat: true } : {});

/** The line under the sheet's switch: what the kind picked starts. */
export function kindHint(picked: SheetKind): string {
  if (picked === 'crew') return 'Several agents from a prefab.';
  return picked === 'plain' ? 'One plain agent.' : 'One agent with a board of its own for the helpers it starts.';
}
