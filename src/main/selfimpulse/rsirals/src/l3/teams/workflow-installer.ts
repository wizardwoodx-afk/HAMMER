// Workflow installer: takes a champion genome from search and installs it
// onto a team — validating lint + graph structure, computing a human-readable
// diff against the incumbent, and emitting champion-installed events.

import type { WorkflowGenome, TeamTopology } from '../types.js';
import type { EventBus } from '../eventbus.js';
import { lintGenome } from '../search/template-lint.js';
import { buildRoleGraph, graphDepth, graphSignature } from './role-graph.js';

export interface InstallReport {
  readonly installed: boolean;
  readonly reason?: string;
  readonly diff: ReadonlyArray<string>;
  readonly stats: {
    readonly roles: number;
    readonly edges: number;
    readonly depth: number;
    readonly templates: number;
  };
}

export interface WorkflowInstallerOptions {
  readonly maxRoles: number;
  readonly maxDepth: number;
  readonly requireLintPass: boolean;
}

export const DEFAULT_INSTALLER_OPTIONS: WorkflowInstallerOptions = {
  maxRoles: 8,
  maxDepth: 6,
  requireLintPass: true,
};

export class WorkflowInstaller {
  private readonly options: WorkflowInstallerOptions;

  constructor(
    private readonly bus: EventBus,
    options: Partial<WorkflowInstallerOptions> = {},
  ) {
    this.options = { ...DEFAULT_INSTALLER_OPTIONS, ...options };
  }

  /**
   * Validate a genome against install constraints and the incumbent topology.
   * Returns the report without mutating anything — the caller applies
   * `toTopology()` on success.
   */
  plan(genome: WorkflowGenome, incumbent?: TeamTopology): InstallReport {
    const diff = incumbent ? topologyDiff(incumbent, genome) : ['(no incumbent — fresh install)'];
    const fail = (reason: string): InstallReport => ({
      installed: false,
      reason,
      diff,
      stats: genomeStats(genome),
    });

    if (this.options.requireLintPass) {
      const lint = lintGenome(genome);
      if (!lint.passed) {
        return fail(`lint failed: ${lint.issues.filter((i) => i.severity === 'error').map((i) => i.message).join('; ')}`);
      }
    }
    if (genome.roles.length > this.options.maxRoles) {
      return fail(`too many roles (${genome.roles.length} > ${this.options.maxRoles})`);
    }
    try {
      const graph = buildRoleGraph({ kind: genome.topology, roles: genome.roles, edges: genome.edges, answerRoles: genome.answerRoles });
      const depth = graphDepth(graph);
      if (depth > this.options.maxDepth) {
        return fail(`graph depth ${depth} exceeds max ${this.options.maxDepth}`);
      }
    } catch (err) {
      return fail(`invalid role graph: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { installed: true, diff, stats: genomeStats(genome) };
  }

  /** Convert a genome into a TeamTopology for SubAgentTeam.setTopology. */
  static toTopology(genome: WorkflowGenome): TeamTopology {
    return {
      kind: genome.topology,
      roles: genome.roles.map((r) => ({ ...r })),
      edges: genome.edges.map((e) => ({ ...e })),
      answerRoles: [...genome.answerRoles],
      templates: genome.templates.map((t) => ({ ...t })),
    };
  }

  /** Plan + emit the champion-installed event; returns the plan report. */
  install(genome: WorkflowGenome, incumbent?: TeamTopology): InstallReport {
    const report = this.plan(genome, incumbent);
    if (report.installed) {
      this.bus.emit('l3/workflow.champion', {
        workflowId: genome.id,
        score: 0, // score is tracked by search; installer reports structure only
        efficiency: 0,
      });
    }
    return report;
  }
}

function genomeStats(genome: WorkflowGenome): InstallReport['stats'] {
  return {
    roles: genome.roles.length,
    edges: genome.edges.length,
    depth: safeDepth(genome),
    templates: genome.templates.length,
  };
}

function safeDepth(genome: WorkflowGenome): number {
  try {
    return graphDepth(buildRoleGraph({ kind: genome.topology, roles: genome.roles, edges: genome.edges, answerRoles: genome.answerRoles }));
  } catch {
    return -1;
  }
}

/** Human-readable structural diff between incumbent topology and genome. */
export function topologyDiff(incumbent: TeamTopology, genome: WorkflowGenome): string[] {
  const lines: string[] = [];
  const incSig = topologySignature(incumbent);
  const genSig = graphSignature({ nodes: genome.roles.map((r) => r.name), edges: genome.edges });
  if (incumbent.kind !== genome.topology) lines.push(`topology: ${incumbent.kind} → ${genome.topology}`);
  const incRoles = new Set(incumbent.roles.map((r) => r.name));
  const genRoles = new Set(genome.roles.map((r) => r.name));
  const added = [...genRoles].filter((r) => !incRoles.has(r));
  const removed = [...incRoles].filter((r) => !genRoles.has(r));
  if (added.length > 0) lines.push(`roles added: ${added.join(', ')}`);
  if (removed.length > 0) lines.push(`roles removed: ${removed.join(', ')}`);
  const incEdges = new Set(incumbent.edges.map((e) => `${e.from}>${e.to}`));
  const genEdges = new Set(genome.edges.map((e) => `${e.from}>${e.to}`));
  const edgesAdded = [...genEdges].filter((e) => !incEdges.has(e));
  const edgesRemoved = [...incEdges].filter((e) => !genEdges.has(e));
  if (edgesAdded.length > 0) lines.push(`edges added: ${edgesAdded.join(', ')}`);
  if (edgesRemoved.length > 0) lines.push(`edges removed: ${edgesRemoved.join(', ')}`);
  if (lines.length === 0 && incSig === genSig) lines.push('structure unchanged; prompt templates may differ');
  return lines;
}

function topologySignature(topology: TeamTopology): string {
  return graphSignature({ nodes: topology.roles.map((r) => r.name), edges: topology.edges });
}
