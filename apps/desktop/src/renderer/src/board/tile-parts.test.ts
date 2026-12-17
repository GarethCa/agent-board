import { describe, expect, it } from 'vitest';
import type { PermissionPrompt } from '@agent-board/daemon/protocol';
import { galleryAgent } from './TileGallery';
import { askOf } from './tile-parts';

const AT = '2026-11-13T09:00:00.000Z';
const prompt: PermissionPrompt = { id: 'p', toolName: 'Bash', toolInput: { command: 'npm test' }, subagent: null, requestedAt: AT, heldUntil: AT, asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null };
const asks = (fields: Partial<PermissionPrompt>) => askOf({ ...galleryAgent('needs-permission'), permissions: [{ ...prompt, ...fields }] });

describe('what a tile waiting on a permission prompt says', () => {
  it('is the tool and what it would do', () => {
    expect(asks({})).toEqual({ tool: 'Bash', text: 'npm test' });
  });

  it('is that it waits in Needs you too, while it is held until it is answered: its terminal shows no prompt', () => {
    expect(asks({ untilAnswered: true })).toEqual({ where: 'Waits for your answer in Needs you', tool: 'Bash', text: 'npm test', title: 'Waits for your answer in Needs you\nBash npm test' });
    expect(asks({ untilAnswered: true, heldUntil: null })).toEqual({ tool: 'Bash', text: 'npm test' });
  });
});
