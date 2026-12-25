/**
 * Skill registry and selection (progressive loading; blueprint §7.1, §16.1).
 *
 * Metadata is always in memory; bodies load on selection. Selection scores
 * name/description keyword overlap against the run goal — a relevance
 * heuristic, never an authorization.
 */

import {
  CoWorkError,
  type SkillDescriptor,
  type SkillPackage,
  type SkillSelectionQuery,
} from "@co-think/contracts";
import { SKILL_TRUST_NOTE } from "@co-think/contracts";
import type { SkillScanResult } from "./loader.js";

export interface SkillStore {
  upsert(descriptor: SkillDescriptor): void;
  get(skillId: string): SkillDescriptor | null;
  list(): readonly SkillDescriptor[];
  setEnabled(skillId: string, enabled: boolean): void;
  remove(skillId: string): void;
}

export class MemorySkillStore implements SkillStore {
  private readonly skills = new Map<string, SkillDescriptor>();

  upsert(descriptor: SkillDescriptor): void {
    this.skills.set(descriptor.id, descriptor);
  }

  get(skillId: string): SkillDescriptor | null {
    return this.skills.get(skillId) ?? null;
  }

  list(): readonly SkillDescriptor[] {
    return [...this.skills.values()].sort((a, b) => a.dirName.localeCompare(b.dirName));
  }

  setEnabled(skillId: string, enabled: boolean): void {
    const descriptor = this.skills.get(skillId);
    if (descriptor !== undefined) {
      this.skills.set(skillId, { ...descriptor, enabled });
    }
  }

  remove(skillId: string): void {
    this.skills.delete(skillId);
  }
}

export interface LoadedSkill {
  readonly descriptor: SkillDescriptor;
  readonly body: string;
  readonly scan: SkillScanResult;
}

export class SkillRegistry {
  private readonly store: SkillStore;
  private readonly bodies = new Map<string, string>();
  private readonly scans = new Map<string, SkillScanResult>();

  constructor(store: SkillStore) {
    this.store = store;
  }

  /** Register a fully parsed package (metadata stage). */
  register(pkg: SkillPackage, scan: SkillScanResult): void {
    this.store.upsert(pkg.descriptor);
    this.scans.set(pkg.descriptor.id, scan);
    // Bodies stay out of memory until selection: progressive loading.
  }

  /** Provide a pre-loaded body (e.g. from built-in assets). */
  loadBody(skillId: string, body: string): void {
    this.bodies.set(skillId, body);
  }

  listDescriptors(): readonly SkillDescriptor[] {
    return this.store.list();
  }

  getDescriptor(skillId: string): SkillDescriptor | null {
    return this.store.get(skillId);
  }

  isEnabled(skillId: string): boolean {
    const descriptor = this.store.get(skillId);
    return descriptor !== null && descriptor.enabled;
  }

  setEnabled(skillId: string, enabled: boolean): void {
    this.store.setEnabled(skillId, enabled);
  }

  /**
   * Progressive load: returns the body only for enabled skills, loading on
   * first selection. Untrusted guidance — the trust note always accompanies.
   */
  select(skillId: string): LoadedSkill | null {
    const descriptor = this.store.get(skillId);
    if (descriptor === null || !descriptor.enabled) {
      return null;
    }
    let body = this.bodies.get(skillId);
    if (body === undefined) {
      throw new CoWorkError({
        code: "skill/not-found",
        message: `body not loaded for ${skillId}`,
        userSafeMessage: "That skill content is not available.",
      });
    }
    const scan = this.scans.get(skillId) ?? { flagged: [], note: SKILL_TRUST_NOTE };
    return { descriptor, body, scan };
  }

  /**
   * Rank enabled skills for a goal by keyword overlap. Returns at most
   * `maxSkills` ids; scoring is advisory.
   */
  selectForGoal(query: SkillSelectionQuery): readonly string[] {
    const goalTokens = tokenize(query.goalText);
    const scored = this.store
      .list()
      .filter((descriptor) => descriptor.enabled)
      .map((descriptor) => {
        const text = `${descriptor.name} ${descriptor.description}`.toLowerCase();
        let score = 0;
        for (const token of goalTokens) {
          if (text.includes(token)) {
            score += 1;
          }
        }
        return { skillId: descriptor.id, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, query.maxSkills);
    return scored.map((entry) => entry.skillId);
  }

  trustNote(): string {
    return SKILL_TRUST_NOTE;
  }
}

function tokenize(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length >= 4)
    .slice(0, 40);
}
