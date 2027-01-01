/**
 * Harness-to-variant serialization: converts the agent's HarnessDefinition
 * into the file-tree form L4's VariantArchive/BlobStore consume (so evolution
 * can diff, gate and archive harness variants), and back. This is the bridge
 * between the live agent and the Darwin Gödel Machine archive.
 */
import { HarnessDefinitionSchema, type HarnessDefinition } from './harness.js';

/** File paths inside a variant source tree that hold the harness. */
export const HARNESS_FILES = {
  manifest: 'harness/manifest.json',
  prompt: 'harness/system-prompt.md',
  workflow: 'harness/workflow.json',
  tools: 'harness/tools.json',
} as const;

/** Serialize a harness into the variant file-tree representation. */
export function harnessToFiles(harness: HarnessDefinition): Record<string, string> {
  return {
    [HARNESS_FILES.manifest]: JSON.stringify(
      { id: harness.id, version: harness.version, metadata: harness.metadata },
      null,
      2,
    ) + '\n',
    [HARNESS_FILES.prompt]: harness.systemPrompt,
    [HARNESS_FILES.workflow]: JSON.stringify(harness.workflow, null, 2) + '\n',
    [HARNESS_FILES.tools]: JSON.stringify(
      { allowlist: harness.toolAllowlist, maxTurns: harness.maxTurns, temperature: harness.temperature },
      null,
      2,
    ) + '\n',
  };
}

/** Reconstruct a harness from a variant file tree; throws on missing files. */
export function filesToHarness(files: Record<string, string>): HarnessDefinition {
  const read = (p: string): string => {
    const c = files[p];
    if (c === undefined) throw new Error(`harness file missing from variant tree: ${p}`);
    return c;
  };
  let manifest: { id: string; version: number; metadata: Record<string, string | number | boolean> };
  try {
    manifest = JSON.parse(read(HARNESS_FILES.manifest)) as typeof manifest;
  } catch (e) {
    throw new Error(`harness manifest is not valid JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  let workflow: unknown;
  try {
    workflow = JSON.parse(read(HARNESS_FILES.workflow));
  } catch (e) {
    throw new Error(`harness workflow is not valid JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  let tools: { allowlist: string[]; maxTurns: number; temperature: number };
  try {
    tools = JSON.parse(read(HARNESS_FILES.tools)) as typeof tools;
  } catch (e) {
    throw new Error(`harness tools config is not valid JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  const raw = {
    id: manifest.id,
    version: manifest.version,
    metadata: manifest.metadata ?? {},
    systemPrompt: read(HARNESS_FILES.prompt),
    workflow,
    toolAllowlist: tools.allowlist,
    maxTurns: tools.maxTurns,
    temperature: tools.temperature,
  };
  const parsed = HarnessDefinitionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`variant tree does not deserialize to a valid harness: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Patch a harness from a variant tree produced by L4 (applies evolved files). */
export function harnessFromVariantFiles(
  current: HarnessDefinition,
  files: Record<string, string>,
): HarnessDefinition {
  const next = filesToHarness(files);
  // Version monotonicity: an evolved variant must never go backwards.
  if (next.version <= current.version && next.systemPrompt !== current.systemPrompt) {
    throw new Error(`evolved harness version ${next.version} must exceed ${current.version}`);
  }
  return next;
}
