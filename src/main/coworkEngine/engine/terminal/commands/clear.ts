// ============================================================================
// TERMINAL COMMAND ENGINE — clear (viewport reset signal)
// ----------------------------------------------------------------------------
// Emits the system line 'CLEAR'; the terminal UI watches for it and wipes
// the viewport (the persisted history is untouched — ring buffer intact).
// ============================================================================

import type { CommandSpec } from '../types';

export const clearSpec: CommandSpec = {
  name: 'clear',
  summary: 'Clear the terminal viewport (history is preserved)',
  usage: 'clear',
  async execute(ctx) {
    ctx.system('CLEAR');
    return 0;
  },
};
