// Seed diversifier for MASS workflow search: builds a structurally diverse
// initial population by pairing each topology seed with role-temperature
// variants, message-graph perturbations, and template swaps — maximizing
// coverage of the search space from generation zero.

import { seededRandom, newId } from '../base.js';
import type { WorkflowGenome, TeamTopologyKind, RoleSpec, TopologyEdges } from '../types.js';
import { genomeFromTopology, genomeSignature } from './genome.js';
import { buildChainTopology, buildStarTopology, buildDebateTopology, buildHierarchicalTopology } from '../teams/topology.js';
import { broadcastGraph } from '../teams/role-graph.js';

export interface DiversifyOptions {
  readonly targetSize: number;
  readonly seed?: number;
  readonly temperatureJitter: number; // ± range added to role temperatures
  readonly includeEdgePerturbations: boolean;
}

export const DEFAULT_DIVERSIFY_OPTIONS: DiversifyOptions = {
  targetSize: 8,
  seed: 42,
  temperatureJitter: 0.3,
  includeEdgePerturbations: true,
};

/** Build a diverse seed population ≥ targetSize (deduplicated by signature). */
export function diversifySeedPopulation(options: Partial<DiversifyOptions> = {}): WorkflowGenome[] {
  const opts = { ...DEFAULT_DIVERSIFY_OPTIONS, ...options };
  const rng = seededRandom(opts.seed ?? 42);
  const seeds: Array<() => ReturnType<typeof buildChainTopology>> = [
    () => buildChainTopology(),
    () => buildStarTopology(),
    () => buildDebateTopology(),
    () => buildHierarchicalTopology(),
  ];

  const population: WorkflowGenome[] = [];
  const seen = new Set<string>();
  const push = (g: WorkflowGenome) => {
    const sig = genomeSignature(g);
    if (!seen.has(sig)) {
      seen.add(sig);
      // deterministic ids so seeded populations are reproducible
      population.push({ ...g, id: `wf_seed_${population.length.toString(36)}` });
    }
  };

  for (const make of seeds) {
    push(genomeFromTopology(make()));
  }

  // variants: temperature jitter + edge perturbations until target reached
  let round = 0;
  const baseKinds: TeamTopologyKind[] = ['chain', 'star', 'debate', 'hierarchical'];
  while (population.length < opts.targetSize && round < 50) {
    void baseKinds;
    const topology = seeds[round % seeds.length]!();
    const variant = genomeFromTopology(topology, 0, []);
    const jitteredRoles: RoleSpec[] = variant.roles.map((r) => ({
      ...r,
      temperature: clampTemp((r.temperature ?? 0.5) + (rng() * 2 - 1) * opts.temperatureJitter),
    }));
    let edges: TopologyEdges = variant.edges;
    if (opts.includeEdgePerturbations && topology.roles.length > 2 && rng() < 0.5) {
      // add one extra edge from a non-answer role to another role (skip self)
      const sources = variant.roles.filter((r) => !variant.answerRoles.includes(r.name));
      const src = sources[Math.floor(rng() * sources.length)];
      const targets = variant.roles.filter((r) => r.name !== src?.name);
      const dst = targets[Math.floor(rng() * targets.length)];
      if (src && dst) {
        edges = [...edges, { from: src.name, to: dst.name }];
      }
    }
    push({
      ...variant,
      id: newId('wf'),
      roles: jitteredRoles,
      edges,
    });
    round++;
  }
  return population;
}

/** Broadcast-augmented seed: turns a chain into a broadcast review graph. */
export function broadcastVariant(genome: WorkflowGenome): WorkflowGenome {
  const graph = broadcastGraph(genome.roles);
  return {
    ...genome,
    id: newId('wf'),
    edges: graph.edges,
    lineage: [...genome.lineage, genome.id],
  };
}

function clampTemp(t: number): number {
  return Math.round(Math.min(1.5, Math.max(0, t)) * 100) / 100;
}

/** Diversity report: fraction of distinct signatures in a population. */
export function diversityScore(population: readonly WorkflowGenome[]): number {
  const sigs = new Set(population.map((g) => genomeSignature(g)));
  return population.length === 0 ? 0 : sigs.size / population.length;
}
