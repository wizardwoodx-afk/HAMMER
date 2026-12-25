"use client";

import { RealTerminal } from "../../../computer/real-terminal";

/* ============================================================================
   SESSION INSPECTOR — terminal view
   ----------------------------------------------------------------------------
   The session's real command line: a live PTY (node-pty via the desktop
   bridge) opened in THIS session's task workspace. Replaced the simulated
   KilnTerminal (audit remediation 2026-12-12) — a pretend OS with fake git/
   docker state inside a session inspector misled more than it taught. The
   Computer module's RealTerminal owns its gates (shell permission, bridge
   presence) and says so in-panel when they apply.
   ========================================================================= */

export function TerminalView({ taskId }: { taskId: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col p-2">
      <div className="min-h-0 flex-1">
        <RealTerminal taskId={taskId} title="Session terminal" className="h-full" />
      </div>
    </div>
  );
}
