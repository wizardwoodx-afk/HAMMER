/**
 * Notification fan-out (blueprint §6.5): local-first delivery of approval
 * requests, completion notices, and health warnings. Transports are plugg
 * OS hooks (Electron Notification, tray badge, sound) supplied by the
 * desktop shell. Nothing leaves the machine.
 */

export type NotificationTone = "signal" | "done" | "danger" | "info";

export interface AppNotification {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tone: NotificationTone;
  readonly runId: string | null;
  readonly createdAt: string;
  readonly dedupeKey: string | null;
}

export type NotificationTransport = {
  readonly id: string;
  supportsTone(tone: NotificationTone): boolean;
  deliver(notification: AppNotification): Promise<void> | void;
};

/** Rules that decide whether a raw event becomes a user notification. */
export interface NotificationRules {
  readonly approvalRequests: boolean;
  readonly runCompletion: boolean;
  readonly runFailures: boolean;
  readonly healthWarnings: boolean;
  readonly quietHours: { readonly startHour: number; readonly endHour: number } | null;
  readonly dedupeWindowMs: number;
}

export const DEFAULT_NOTIFICATION_RULES: NotificationRules = {
  approvalRequests: true,
  runCompletion: true,
  runFailures: true,
  healthWarnings: true,
  quietHours: null,
  dedupeWindowMs: 5 * 60_000,
};

export class NotificationService {
  private readonly transports: NotificationTransport[] = [];
  private readonly rules: NotificationRules;
  private readonly recent: { key: string; at: number }[] = [];
  private readonly history: AppNotification[] = [];

  constructor(rules: Partial<NotificationRules> = {}) {
    this.rules = { ...DEFAULT_NOTIFICATION_RULES, ...rules };
  }

  registerTransport(transport: NotificationTransport): void {
    this.transports.push(transport);
  }

  /** Build a notification from a run event; returns null when suppressed. */
  fromEvent(event: { type: string; payload: Record<string, unknown>; runId: string; at: string }): AppNotification | null {
    switch (event.type) {
      case "approval.requested":
        if (!this.rules.approvalRequests) return null;
        return this.make({
          title: "Approval needed",
          body: `${String(event.payload.verb)} — ${String(event.payload.targetSummary).slice(0, 120)}`,
          tone: "signal",
          runId: event.runId,
          at: event.at,
          dedupeKey: `approval:${String(event.payload.approvalId)}`,
        });
      case "run.completed":
        if (!this.rules.runCompletion) return null;
        return this.make({
          title: "Task completed",
          body: String(event.payload.summary ?? "").slice(0, 160),
          tone: "done",
          runId: event.runId,
          at: event.at,
          dedupeKey: `done:${event.runId}`,
        });
      case "run.partial":
        if (!this.rules.runCompletion) return null;
        return this.make({
          title: "Task partially done",
          body: "Some completion criteria are unmet; review the run.",
          tone: "info",
          runId: event.runId,
          at: event.at,
          dedupeKey: `partial:${event.runId}`,
        });
      case "run.failed":
        if (!this.rules.runFailures) return null;
        return this.make({
          title: "Task failed",
          body: String(event.payload.userSafeMessage ?? "The run stopped with an error.").slice(0, 160),
          tone: "danger",
          runId: event.runId,
          at: event.at,
          dedupeKey: `failed:${event.runId}`,
        });
      case "run.blocked":
        if (!this.rules.runFailures) return null;
        return this.make({
          title: "Task blocked",
          body: String(event.payload.reason ?? "").slice(0, 160),
          tone: "danger",
          runId: event.runId,
          at: event.at,
          dedupeKey: `blocked:${event.runId}`,
        });
      case "budget.exceeded":
        return this.make({
          title: "Budget reached",
          body: `The run stopped at its ${String(event.payload.resource)} limit.`,
          tone: "info",
          runId: event.runId,
          at: event.at,
          dedupeKey: `budget:${event.runId}:${String(event.payload.resource)}`,
        });
      default:
        return null;
    }
  }

  /** Deliver through all matching transports (fire-and-forget). */
  async deliver(notification: AppNotification): Promise<void> {
    if (this.suppressed(notification)) {
      return;
    }
    this.history.push(notification);
    if (this.history.length > 200) {
      this.history.shift();
    }
    for (const transport of this.transports) {
      if (!transport.supportsTone(notification.tone)) {
        continue;
      }
      try {
        await transport.deliver(notification);
      } catch {
        // Transports are best-effort; a failed channel never blocks others.
      }
    }
  }

  recentNotifications(limit = 50): readonly AppNotification[] {
    return this.history.slice(-limit).reverse();
  }

  private make(input: { title: string; body: string; tone: NotificationTone; runId: string | null; at: string; dedupeKey: string | null }): AppNotification {
    return {
      id: `note-${crypto.randomUUID()}`,
      title: input.title,
      body: input.body,
      tone: input.tone,
      runId: input.runId,
      createdAt: input.at,
      dedupeKey: input.dedupeKey,
    };
  }

  private suppressed(notification: AppNotification): boolean {
    const now = Date.now();
    if (notification.dedupeKey !== null) {
      const seen = this.recent.find((entry) => entry.key === notification.dedupeKey && now - entry.at < this.rules.dedupeWindowMs);
      if (seen !== undefined) {
        return true;
      }
      this.recent.push({ key: notification.dedupeKey, at: now });
    }
    if (this.rules.quietHours !== null) {
      const hour = new Date(notification.createdAt).getHours();
      const { startHour, endHour } = this.rules.quietHours;
      const inQuiet = startHour <= endHour
        ? hour >= startHour && hour < endHour
        : hour >= startHour || hour < endHour;
      if (inQuiet && notification.tone !== "signal") {
        return true;
      }
    }
    return false;
  }
}

/**
 * Progress ring computation shared by tray badges and the runs list:
 * converts step counts + awaiting state into a compact ring model.
 */
export interface RingModel {
  readonly fraction: number;
  readonly quadrant: 0 | 1 | 2 | 3 | 4; // 4 = complete
  readonly tone: NotificationTone;
}

export function ringFor(input: { completed: number; total: number; status: string }): RingModel {
  const fraction = input.total === 0 ? 0 : input.completed / input.total;
  const quadrant = fraction >= 1 ? 4 : fraction >= 0.75 ? 3 : fraction >= 0.5 ? 2 : fraction >= 0.25 ? 1 : 0;
  const tone: NotificationTone =
    input.status === "failed" || input.status === "blocked" ? "danger"
    : input.status === "completed" ? "done"
    : input.status === "awaiting-plan-approval" || input.status === "awaiting-action-approval" || input.status === "awaiting-user-input" ? "signal"
    : "info";
  return { fraction, quadrant, tone };
}
