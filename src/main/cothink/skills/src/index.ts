/**
 * @co-think/skills — skill loader, validator, registry, trust scanning.
 *
 * Skills are procedural knowledge packages (SKILL.md + assets). Skill text
 * is untrusted guidance: selecting it into context never grants permission,
 * and scripts found in skill folders are listed for review, never executed.
 */

export * from "./loader.js";
export * from "./registry.js";
export * from "./builtin.js";
export * from "./packaging.js";
export * from "./review.js";
export * from "./index-search.js";

import { discoverSkills, parseSkillPackage, scanSkill } from "./loader.js";
import { SkillRegistry, MemorySkillStore } from "./registry.js";
import { BUILTIN_SKILLS } from "./builtin.js";
import type { SkillPackage } from "@co-think/contracts";

export interface BuiltinSkillLoadResult {
  readonly registry: SkillRegistry;
  readonly loaded: readonly string[];
  readonly problems: readonly string[];
}

/**
 * Load built-in skills from in-memory content (no filesystem dependency).
 * Bodies are registered eagerly because they ship with the app.
 */
export function loadBuiltinSkills(): BuiltinSkillLoadResult {
  const registry = new SkillRegistry(new MemorySkillStore());
  const loaded: string[] = [];
  const problems: string[] = [];
  for (const skill of BUILTIN_SKILLS) {
    try {
      const discovered = discoverVirtual(skill.dirName, skill.content);
      registry.register(discovered, scanSkill(discovered));
      registry.loadBody(discovered.descriptor.id, discovered.body);
      loaded.push(discovered.descriptor.id);
    } catch (error) {
      problems.push(`${skill.dirName}: ${(error as Error).message}`);
    }
  }
  return { registry, loaded, problems };
}

function discoverVirtual(dirName: string, content: string): SkillPackage {
  return parseSkillPackage({
    dirName,
    raw: content,
    bytes: Buffer.byteLength(content, "utf8"),
    dir: `virtual://${dirName}`,
    source: "builtin",
    installedAt: new Date().toISOString(),
  });
}
