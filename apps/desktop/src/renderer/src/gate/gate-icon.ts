import { Shield, ShieldCheck, ShieldX, type LucideIcon } from 'lucide-react';
import type { GateRun } from '@agent-board/daemon/protocol';

/** A gate's icon by how its run went: a tick only for a pass, a cross only for a failure. */
export const gateIcon = (gate: GateRun | undefined): LucideIcon => (gate?.status === 'passed' ? ShieldCheck : gate?.status === 'failed' ? ShieldX : Shield);
