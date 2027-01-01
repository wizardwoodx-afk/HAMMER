/** Shared numbers the engine wills itself by. All hard walls, not preferences. */

export const WEIGHT_FLOOR = 0.2
export const WEIGHT_CEILING = 1.5

/** Rows kept on disk. Oldest settled ones go first. */
export const MAX_STORED_INSIGHTS = 300
/** Activity log lines kept on disk; the pane shows the recent tail. */
export const MAX_STORED_ACTIVITY = 200

/** Cadence walls the old service honoured; kept identical so a hand-written
 *  settings value can never turn the watcher into a disk hammer. */
export const CADENCE_FLOOR_MINUTES = 5
export const CADENCE_CEILING_MINUTES = 720

/** Beats land every minute; a burst should cost one look. */
export const HEARTBEAT_DEBOUNCE_MS = 5_000
/** A file-change storm (a branch checkout) is still one re-look per folder. */
export const FILE_CHANGE_COOLDOWN_MS = 10 * 60_000
/** Task events are cheap; a retry loop should not re-ask every status flip. */
export const TASK_EVENT_COOLDOWN_MS = 60_000

/** How many watch roots one cycle may read — the old watcher's wall, kept. */
export const MAX_WATCH_ROOTS = 16
/** Task workspaces are the app's own folders and there can be dozens. */
export const MAX_TASK_WORKSPACES = 8

/** One LLM scoring call must stay small; a truncated reply fails safe. */
export const LLM_SYSTEM_MAX_CHARS = 2_000
export const LLM_TIMEOUT_MS = 10_000
