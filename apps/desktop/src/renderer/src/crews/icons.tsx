import { Bot, Bug, Eye, Hammer, Network, Palette, PenLine, RefreshCw, Rocket, Search, Ticket, Users, Zap, type LucideIcon } from 'lucide-react';
import { ORCHESTRATOR_ROLE, type PrefabMember } from '@agent-board/daemon/protocol';

/**
 * A member's icon, by its role, as its tile's role badge draws it: a design reviewer (its name or id says so) gets an
 * eye, so two reviewers tell apart at a glance.
 */
export function RoleIcon({ member }: { member: Pick<PrefabMember, 'id' | 'name' | 'role'> }) {
  const { role } = member;
  if (role === 'implementer') return <Hammer aria-hidden />;
  if (role === 'reviewer') return /design/i.test(`${member.name ?? ''} ${member.id}`) ? <Eye aria-hidden /> : <Search aria-hidden />;
  if (role === 'follow-up-reviewer') return <RefreshCw aria-hidden />;
  if (role === ORCHESTRATOR_ROLE) return <Network aria-hidden />;
  return <PenLine aria-hidden />;
}

/** A prefab's own icons, by their names in the file. */
const PREFAB_ICONS = new Map<string, { label: string; Icon: LucideIcon }>([
  ['bug', { label: 'Bug', Icon: Bug }],
  ['ticket', { label: 'Ticket', Icon: Ticket }],
  ['crew', { label: 'Crew', Icon: Users }],
  ['palette', { label: 'Palette', Icon: Palette }],
  ['review', { label: 'Review', Icon: Search }],
  ['rocket', { label: 'Rocket', Icon: Rocket }],
  ['agent', { label: 'Agent', Icon: Bot }],
  ['spike', { label: 'Spike', Icon: Zap }],
  ['lead', { label: 'Lead', Icon: Network }],
]);

/** The icons a prefab may pick, in the order a row offers them. */
export const PICKED_ICONS = ['bug', 'ticket', 'crew', 'palette', 'review', 'rocket'] as const;

export const prefabIconLabel = (icon: string): string => PREFAB_ICONS.get(icon)?.label ?? icon;

export function PrefabIcon({ icon }: { icon: string }) {
  const Icon = PREFAB_ICONS.get(icon)?.Icon ?? Users;
  return <Icon aria-hidden />;
}

/** The most faces a row shows before it says how many more. */
const MAX_ROW_FACES = 4;

/** A crew at a glance, in a row of a menu, a sheet or ⌘K: a small face for each member, so two crews tell apart. */
export function CrewFaces({ members, most = MAX_ROW_FACES }: { members: readonly Pick<PrefabMember, 'id' | 'name' | 'role'>[]; most?: number }) {
  const more = members.length - most;
  return (
    <span className="crew-faces" aria-hidden>
      {members.slice(0, most).map((member) => (
        <span key={member.id} className="crew-face">
          <RoleIcon member={member} />
        </span>
      ))}
      {more > 0 && <span className="crew-faces-more">+{more}</span>}
    </span>
  );
}
