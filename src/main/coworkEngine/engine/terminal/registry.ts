// ============================================================================
// TERMINAL COMMAND ENGINE — command registry
// ----------------------------------------------------------------------------
// Name (and alias) -> CommandSpec resolution for the executor, the mutating
// set used to decide pre_terminal snapshots, and the sandboxed name list.
// `help` and `which` consume the same registry through the executor-injected
// view (no command -> registry import cycle). The DB-bound `history` builtin is
// intentionally excluded from this stage; the rest of the set is unchanged.
// ============================================================================

import { awkSpec } from './commands/awk';
import { jqSpec } from './commands/jq';
import { tarSpec, zipSpec, unzipSpec } from './commands/archive-tools';
import { nlSpec, teeSpec, columnSpec, seqSpec, basenameSpec, dirnameSpec, md5sumSpec, sha1sumSpec, trueSpec, falseSpec, manSpec } from './commands/misc';
import { catSpec } from './commands/cat';
import { cdSpec, pwdSpec } from './commands/cd';
import { clearSpec } from './commands/clear';
import { cpSpec, mvSpec } from './commands/mv';
import { cutSpec } from './commands/cut';
import { dateSpec } from './commands/date';
import { duSpec } from './commands/du';
import { echoSpec } from './commands/echo';
import { envSpec, whichSpec, whoamiSpec } from './commands/which';
import { fileSpec, statSpec } from './commands/stat';
import { findSpec } from './commands/find';
import { grepSpec } from './commands/grep';
import { headSpec, tailSpec } from './commands/head';
import { helpSpec } from './commands/help';
import { lsSpec } from './commands/ls';
import { mkdirSpec, touchSpec } from './commands/mkdir';
import { rmSpec } from './commands/rm';
import { SANDBOXED_NOTICE_NAMES, buildSandboxedSpecs } from './commands/sandboxed';
import { sha256sumSpec, base64Spec } from './commands/sha256sum';
import { sortSpec, uniqSpec } from './commands/sort';
import { treeSpec } from './commands/tree';
import { wcSpec } from './commands/wc';
import type { CommandSpec } from './types';

// ---------------------------------------------------------------------------
// Registry construction
// ---------------------------------------------------------------------------

const BUILTIN_SPECS: readonly CommandSpec[] = [
  lsSpec,
  cdSpec,
  pwdSpec,
  catSpec,
  echoSpec,
  mkdirSpec,
  touchSpec,
  rmSpec,
  mvSpec,
  cpSpec,
  headSpec,
  tailSpec,
  wcSpec,
  grepSpec,
  findSpec,
  treeSpec,
  statSpec,
  fileSpec,
  duSpec,
  sortSpec,
  uniqSpec,
  cutSpec,
  dateSpec,
  whoamiSpec,
  whichSpec,
  envSpec,
  sha256sumSpec,
  base64Spec,
  clearSpec,
  helpSpec,
  awkSpec,
  jqSpec,
  tarSpec,
  zipSpec,
  unzipSpec,
  nlSpec,
  teeSpec,
  columnSpec,
  seqSpec,
  basenameSpec,
  dirnameSpec,
  md5sumSpec,
  sha1sumSpec,
  trueSpec,
  falseSpec,
  manSpec,
];

const REGISTRY: ReadonlyMap<string, CommandSpec> = (() => {
  const map = new Map<string, CommandSpec>();
  const register = (spec: CommandSpec): void => {
    map.set(spec.name, spec);
    for (const alias of spec.aliases ?? []) map.set(alias, spec);
  };
  for (const spec of BUILTIN_SPECS) register(spec);
  for (const spec of buildSandboxedSpecs()) register(spec);
  return map;
})();

/** Resolves a command name or alias; null when unknown (exit 127 path). */
export function getCommand(name: string): CommandSpec | null {
  return REGISTRY.get(name) ?? null;
}

/** Unique specs sorted by name (help table, registry views). */
export function allCommands(): CommandSpec[] {
  const seen = new Set<string>();
  const specs: CommandSpec[] = [];
  for (const spec of REGISTRY.values()) {
    if (seen.has(spec.name)) continue;
    seen.add(spec.name);
    specs.push(spec);
  }
  return specs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Mutation classification (snapshot decisions in the executor)
// ---------------------------------------------------------------------------

/** Commands whose execution mutates the VFS (redirect writes excluded). */
export const MUTATING_COMMANDS: ReadonlySet<string> = new Set(['rm', 'mv', 'cp', 'mkdir', 'touch', 'tar', 'unzip', 'tee']);

export function isMutatingCommand(name: string): boolean {
  return MUTATING_COMMANDS.has(name);
}

/** Sandboxed names that only print guidance (sorted for stable display). */
export const SANDBOXED_COMMANDS: readonly string[] = [...SANDBOXED_NOTICE_NAMES].sort();

/**
 * The registry view injected into every CommandContext — keeps `which` and
 * `help` decoupled from this module's import graph.
 */
export const REGISTRY_VIEW = {
  list: allCommands,
  get: (name: string): CommandSpec | null => getCommand(name),
} as const;
