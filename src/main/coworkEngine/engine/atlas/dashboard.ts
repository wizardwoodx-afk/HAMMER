// Dashboard projection with per-section honest degradation.

/**
 * Builds one cross-subsystem snapshot from the optional facades and the
 * timeline's own aggregates. Every section is read inside `readSection`: an
 * absent facade reports `available: false` with a reason, and a throwing
 * facade degrades the same way. The timeline section is atlas-owned and is
 * never absent.
 */

import type { AtlasConfig } from './config';
import type { Millis } from './types';
import {
  readSection,
  sectionUnavailable,
  type ActivityBucket,
  type AtlasOptions,
  type DashboardSnapshot,
} from './types';
import type { TimelineStats } from './timeline';

/** The active mission statuses counted in the header chip. */
const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['queued', 'planning', 'executing', 'waiting_approval']);

/** Cross-subsystem snapshot builder. */
export class DashboardAggregator {
  private readonly options: AtlasOptions;
  private readonly config: AtlasConfig;
  private readonly timelineStats: () => TimelineStats;

  constructor(options: AtlasOptions, config: AtlasConfig, timelineStats: () => TimelineStats) {
    this.options = options;
    this.config = config;
    this.timelineStats = timelineStats;
  }

  /** Build the full snapshot. Sections fail independently by design. */
  snapshot(now: Millis): DashboardSnapshot {
    return {
      generatedAt: now,
      missions: this.missionsSection(),
      approvals: this.approvalsSection(),
      agent: this.agentSection(),
      spend: this.spendSection(),
      computerUse: this.computerUseSection(),
      isolation: this.isolationSection(),
      observatory: this.observatorySection(),
      timeline: this.timelineSection(),
    };
  }

  /** Mission status histogram, active count and most recent missions. */
  private missionsSection(): DashboardSnapshot['missions'] {
    const missions = this.options.missions;
    if (missions === undefined) return sectionUnavailable('missions_facade_absent');
    return readSection(() => {
      const all = missions.list();
      const byStatusMap = new Map<string, number>();
      for (const mission of all) byStatusMap.set(mission.status, (byStatusMap.get(mission.status) ?? 0) + 1);
      const byStatus = [...byStatusMap.entries()]
        .map(([status, count]) => ({ status, count }))
        .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));
      const recent = [...all]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, this.config.dashboardRecentMissions)
        .map((mission) => ({
          id: mission.id,
          status: mission.status,
          text: mission.goal.text,
          createdAt: mission.createdAt,
        }));
      return {
        byStatus,
        active: all.filter((mission) => ACTIVE_STATUSES.has(mission.status)).length,
        total: all.length,
        recent,
      };
    });
  }

  /** Approval queue depth and 24h resolution counters. */
  private approvalsSection(): DashboardSnapshot['approvals'] {
    const approvals = this.options.approvals;
    if (approvals === undefined) return sectionUnavailable('approvals_facade_absent');
    return readSection(() => {
      const stats = approvals.stats();
      const queue = approvals
        .list('pending')
        .slice(0, 25)
        .map((request) => ({ id: request.id, createdAt: request.createdAt }));
      return {
        pending: stats.pending,
        approved24h: stats.approved24h,
        denied24h: stats.denied24h,
        expired24h: stats.expired24h,
        queue,
      };
    });
  }

  /** Single-agent state and queue depth. */
  private agentSection(): DashboardSnapshot['agent'] {
    const agent = this.options.agent;
    if (agent === undefined) return sectionUnavailable('agent_facade_absent');
    return readSection(() => {
      const status = agent.status();
      return { state: status.state, queueDepth: status.queueDepth };
    });
  }

  /** Spend totals; the workspace has one agent, so no per-agent breakdown. */
  private spendSection(): DashboardSnapshot['spend'] {
    const spend = this.options.spend;
    if (spend === undefined) return sectionUnavailable('spend_facade_absent');
    return readSection(() => ({
      totalUsd: spend.totalUsd(),
      todayUsd: spend.todayUsd(),
    }));
  }

  /** Session status pill. */
  private computerUseSection(): DashboardSnapshot['computerUse'] {
    const computerUse = this.options.computerUse;
    if (computerUse === undefined) return sectionUnavailable('computer_use_facade_absent');
    return readSection(() => {
      const snapshot = computerUse.snapshot();
      return { state: snapshot.state, actionCount: snapshot.actionCount };
    });
  }

  /** Isolation posture card. */
  private isolationSection(): DashboardSnapshot['isolation'] {
    const isolation = this.options.isolation;
    if (isolation === undefined) return sectionUnavailable('isolation_facade_absent');
    return readSection(() => {
      const snapshot = isolation();
      return {
        platform: snapshot.platform,
        kind: snapshot.kind,
        kernelEnforced: snapshot.kernelEnforced,
        limitations: snapshot.limitations,
        probedAt: snapshot.probedAt,
      };
    });
  }

  /** Alert summary and SLO counters. */
  private observatorySection(): DashboardSnapshot['observatory'] {
    const observatory = this.options.observatory;
    if (observatory === undefined) return sectionUnavailable('observatory_facade_absent');
    return readSection(() => {
      const recent = observatory
        .alerts(this.config.dashboardRecentAlerts)
        .map((alert) => ({ id: alert.id, severity: alert.severity, title: alert.title, at: alert.at }));
      const slo = observatory.sloSummary();
      return {
        openAlerts: recent.length,
        recent,
        sloTotal: slo.total,
        sloHealthy: slo.healthy,
      };
    });
  }

  /** Atlas-owned timeline section; never absent. */
  private timelineSection(): DashboardSnapshot['timeline'] {
    return readSection(() => {
      const stats = this.timelineStats();
      const activity: readonly ActivityBucket[] = stats.activity;
      return {
        persistedEntries: stats.persistedEntries,
        lastEventAt: stats.lastEventAt,
        headSeq: stats.headSeq,
        activity,
        byTypeTop: stats.byTypeTop,
      };
    });
  }
}
