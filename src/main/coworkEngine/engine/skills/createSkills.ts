/**
 * Composition factory for the skills module (Spec §5.2 U2).
 *
 * Wires the loader, retriever and capture pipeline over the injected ports,
 * sharing one change bus so loader mutations (promote/reject/reload)
 * invalidate the retriever's hydration cache. Returns the {@link Skills}
 * facade the runtime and service shell program against.
 */

import { SkillCapture } from "./capture";
import type { CaptureInput } from "./capture";
import { skillsPromptBlock } from "./digest";
import { SkillLoader } from "./loader";
import type { SkillLoadReport } from "./loader";
import { SkillRetriever } from "./retrieval";
import type { SkillMatch, SkillStatus, SkillsDeps } from "./types";
import { createSkillChangeBus } from "./types";
import type { CaptureCandidate, SkillFile, Skills } from "./types";
import type { SkillRecordData } from "../storage/ports";

/**
 * Assemble the skills module.
 *
 * @param deps - injected ports (fs, store, gateway, clock) plus config;
 *   `changeBus` and `evaluator` are optional — a bus is created here when
 *   omitted, and the capture pipeline falls back to the structural
 *   evaluator.
 * @returns the module facade (loader / retriever / capture plus delegating
 *   convenience methods).
 * @example
 * ```ts
 * const skills = createSkills({ fs, store, gateway, clock, dirs });
 * await skills.loadConfigured();
 * const matches = await skills.match("deploy the service", 3);
 * ```
 */
export function createSkills(deps: SkillsDeps): Skills {
  const changeBus = deps.changeBus ?? createSkillChangeBus();
  const wired: SkillsDeps = { ...deps, changeBus };

  const loader = new SkillLoader(wired);
  const retriever = new SkillRetriever(wired);
  const capture = new SkillCapture(wired, loader);

  return {
    loader,
    retriever,
    capture,

    async loadConfigured(): Promise<SkillLoadReport> {
      return loader.loadConfigured();
    },

    async match(goal: string, k?: number): Promise<SkillMatch[]> {
      return retriever.match(goal, k);
    },

    async hydrate(name: string, runId?: string): Promise<SkillFile> {
      return retriever.hydrate(name, runId);
    },

    async maybeCapture(input: CaptureInput): Promise<CaptureCandidate[]> {
      return capture.maybeCapture(input);
    },

    async propose(candidate: CaptureCandidate): Promise<{ name: string; skillMd: string }> {
      return loader.writeProposed(candidate);
    },

    async promote(name: string, by?: string): Promise<{ name: string; path: string; bytes: number }> {
      return loader.promote(name, by);
    },

    async reject(name: string, reason: string): Promise<{ name: string; status: SkillStatus }> {
      return loader.reject(name, reason);
    },

    promptBlock(matches: readonly SkillMatch[]): string {
      return skillsPromptBlock(matches);
    },

    async list(status?: SkillStatus): Promise<SkillRecordData[]> {
      return deps.store.list(status);
    },
  };
}
