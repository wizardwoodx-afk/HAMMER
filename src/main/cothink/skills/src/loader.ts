/**
 * Skill loader (blueprint §7.1, CW-015).
 *
 * Progressive loading: metadata (name/description) is parsed for every
 * discovered skill up front; the body loads only when a skill is selected
 * into a run's context. Skill text is untrusted guidance — never permission.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import {
  CoWorkError,
  contentHashOfUtf8,
  nowIso,
  parseFrontmatter,
  frontmatterToMetadata,
  scanForInjectionPatterns,
  SkillLimits,
  type SkillDescriptor,
  type SkillMetadata,
  type SkillPackage,
  type SkillSource,
} from "@co-think/contracts";

export class SkillLoadError extends CoWorkError {
  constructor(code: "skill/invalid-metadata" | "skill/too-large" | "skill/unsafe-path" | "skill/not-found", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "SkillLoadError";
  }
}

export interface DiscoverOptions {
  /** Directory containing one subdirectory per skill. */
  readonly root: string;
  readonly source: SkillSource;
  readonly installedAt?: string;
}

export interface DiscoveryResult {
  readonly packages: readonly SkillPackage[];
  readonly problems: readonly { readonly dirName: string; readonly reason: string }[];
}

/**
 * Discover skills under a root directory. A skill directory must contain
 * SKILL.md; asset/script files are listed but never executed.
 */
export function discoverSkills(options: DiscoverOptions): DiscoveryResult {
  const packages: SkillPackage[] = [];
  const problems: { dirName: string; reason: string }[] = [];
  let rootEntries: nodeFs.Dirent[];
  try {
    rootEntries = nodeFs.readdirSync(options.root, { withFileTypes: true });
  } catch {
    return { packages, problems: [{ dirName: options.root, reason: "root not readable" }] };
  }
  for (const entry of rootEntries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dirName = entry.name;
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(dirName)) {
      problems.push({ dirName, reason: "directory name outside allowed pattern" });
      continue;
    }
    try {
      const skillMdPath = nodePath.join(options.root, dirName, "SKILL.md");
      const raw = nodeFs.readFileSync(skillMdPath, "utf8");
      const stat = nodeFs.statSync(skillMdPath);
      const pkg = parseSkillPackage({
        dirName,
        raw,
        bytes: stat.size,
        dir: nodePath.join(options.root, dirName),
        source: options.source,
        installedAt: options.installedAt ?? nowIso(),
      });
      packages.push(pkg);
    } catch (error) {
      const reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "SKILL.md missing" : (error as Error).message.slice(0, 200);
      problems.push({ dirName, reason });
    }
  }
  return { packages, problems };
}

/** Parse + validate one SKILL.md into a SkillPackage. */
export function parseSkillPackage(input: {
  dirName: string;
  raw: string;
  bytes: number;
  dir: string;
  source: SkillSource;
  installedAt: string;
}): SkillPackage {
  if (input.bytes > SkillLimits.maxSkillMdBytes) {
    throw new SkillLoadError("skill/too-large", `SKILL.md exceeds ${SkillLimits.maxSkillMdBytes} bytes`, "That skill file is too large to load.");
  }
  const parsed = parseFrontmatter(input.raw);
  if (parsed === null) {
    throw new SkillLoadError("skill/invalid-metadata", "no frontmatter block", "That skill file is missing its metadata header.");
  }
  const meta = frontmatterToMetadata(parsed.frontmatter);
  if (!meta.ok) {
    throw new SkillLoadError("skill/invalid-metadata", meta.issues.join("; "), "That skill has invalid metadata.");
  }
  if (parsed.body.length > SkillLimits.maxBodyBytes) {
    throw new SkillLoadError("skill/too-large", "body exceeds cap", "That skill is too large to load.");
  }

  const assets: { name: string; bytes: number }[] = [];
  const scripts: string[] = [];
  const warnings: string[] = [];
  let assetBytes = 0;
  const walk = (dir: string, prefix: string): void => {
    let entries: nodeFs.Dirent[];
    try {
      entries = nodeFs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (rel === "SKILL.md") {
        continue;
      }
      if (/\.(sh|bash|zsh|fish|ps1|bat|cmd|exe|dll|so|dylib|py|pyc|js|mjs|cjs)$/iu.test(entry.name)) {
        scripts.push(rel);
        warnings.push(`script file present: ${rel} (requires review; scripts are not executed by Co-THINK)`);
        continue;
      }
      try {
        const stat = nodeFs.statSync(full);
        assetBytes += stat.size;
        if (assetBytes > SkillLimits.maxAssetsBytes) {
          warnings.push("asset size cap exceeded; assets truncated from listing");
          return;
        }
        assets.push({ name: rel, bytes: stat.size });
      } catch {
        warnings.push(`unreadable asset: ${rel}`);
      }
    }
  };
  walk(input.dir, "");
  if (assets.length > SkillLimits.maxAssetCount) {
    warnings.push(`asset count ${assets.length} exceeds cap ${SkillLimits.maxAssetCount}`);
  }

  const bodyBytes = Buffer.byteLength(parsed.body, "utf8");
  const descriptor: SkillDescriptor = {
    id: `skill-${input.dirName}`,
    dirName: input.dirName,
    name: meta.metadata.name,
    description: meta.metadata.description,
    version: meta.metadata.version ?? null,
    allowedTools: meta.metadata.allowedTools ?? [],
    source: input.source,
    contentHash: contentHashOfUtf8(input.raw),
    metadataBytes: input.raw.length - bodyBytes,
    bodyBytes,
    installedAt: input.installedAt,
    enabled: true,
    scripts,
    assetCount: assets.length,
    warnings,
  };
  return {
    descriptor,
    frontmatter: meta.metadata,
    body: parsed.body,
    raw: input.raw,
    assets,
  };
}

export interface SkillScanResult {
  readonly flagged: readonly { readonly label: string; readonly excerpt: string }[];
  readonly note: string;
}

/**
 * Non-authoritative injection scan for a skill body. Flags surface in the
 * UI and provenance; they never change permissions (blueprint §17.4).
 */
export function scanSkill(pkg: SkillPackage): SkillScanResult {
  const flagged = scanForInjectionPatterns(pkg.body);
  return {
    flagged,
    note:
      flagged.length === 0
        ? "No injection patterns detected (heuristic scan; not a security guarantee)."
        : "Instruction-injection patterns detected in skill text. Treat its guidance with extra caution.",
  };
}

export function validateAllowedTools(metadata: SkillMetadata, registeredToolIds: readonly string[]): { ok: boolean; unknown: readonly string[] } {
  if (metadata.allowedTools === undefined) {
    return { ok: true, unknown: [] };
  }
  const registered = new Set(registeredToolIds);
  const unknown = metadata.allowedTools.filter((toolId) => !registered.has(toolId));
  return { ok: unknown.length === 0, unknown };
}
