/**
 * The skills prompt block (Spec §3.2 progressive disclosure contract).
 *
 * ONLY name + description (and the match score) enter planner prompts — one
 * line per skill. Full bodies never appear here; the executor hydrates them
 * on demand via the retriever when a step actually uses a skill. This keeps
 * context overhead near zero for a large catalog, which is the whole point
 * of the Agent Skills design the spec adopts.
 */

import type { SkillFile, SkillMatch } from "./types";

/** Maximum skills rendered into one prompt block (defensive cap). */
export const MAX_SKILLS_IN_PROMPT = 8;

/** Header of the block — stable text, safe for prompt-prefix caching (U5). */
export const SKILLS_BLOCK_HEADER = "## Skills";

/** The disclosure rule, spelled out for the model. */
const DISCLOSURE_NOTE =
  "Only names and short descriptions are listed. When a step should use a skill, its full instructions are loaded into context on demand.";

/**
 * Render one match as a single prompt line: `- name: description (score x)`.
 *
 * @param match - a retrieval hit.
 * @returns the deterministic one-line representation.
 */
export function skillLine(match: SkillMatch): string {
  return `- ${match.name}: ${match.description} (score ${match.score.toFixed(2)})`;
}

/**
 * Render the compact skills block for a planner prompt.
 *
 * Determinism: matches are capped at {@link MAX_SKILLS_IN_PROMPT}, ordered by
 * descending score with name as the tie-break, so the same retrieval set
 * always renders byte-identical text (CONVENTIONS §4 — prompt-prefix cache
 * stability, Spec §5.5 U5).
 *
 * @param matches - retrieval hits (name + description + score).
 * @param options.max - cap on rendered lines (default
 *   {@link MAX_SKILLS_IN_PROMPT}, clamped to ≥ 0).
 * @returns the prompt block; an empty string when there are no matches (an
 *   empty section would waste tokens and invite hallucinated skills).
 */
export function skillsPromptBlock(
  matches: readonly SkillMatch[],
  options: { max?: number } = {},
): string {
  const max = Math.max(0, options.max ?? MAX_SKILLS_IN_PROMPT);
  if (matches.length === 0 || max === 0) return "";

  const ordered = [...matches]
    .sort((a, b) => b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, max);

  const lines = [SKILLS_BLOCK_HEADER, "", DISCLOSURE_NOTE, ""];
  for (const match of ordered) {
    lines.push(skillLine(match));
  }
  return lines.join("\n");
}

/** Header of the hydrated block — stable text for prefix-cache stability. */
export const SKILL_BODY_HEADER = "## Skill instructions";

/** The usage framing injected with a hydrated skill body. */
const HYDRATION_NOTE =
  "Follow these instructions for the steps that use this skill; they were captured from verified runs or authored by a human.";

/**
 * Render the hydrated-instruction block the EXECUTOR injects when a step
 * actually uses a skill — the second half of the progressive-disclosure
 * contract (Spec §3.2). The planner saw only the one-line digest; at the
 * moment of use, this block (and nothing else) enters the step's context.
 *
 * @param file - the hydrated skill file (from the retriever).
 * @returns the prompt block: header, description, when-to-use, the body
 *   verbatim, and a scripts notice when the skill bundles any.
 */
export function skillBodyBlock(file: SkillFile): string {
  const lines: string[] = [SKILL_BODY_HEADER, "", HYDRATION_NOTE, ""];
  lines.push(`Skill: ${file.name}`);
  lines.push(`Description: ${file.description}`);
  if (file.whenToUse.length > 0) {
    lines.push(`When to use: ${file.whenToUse}`);
  }
  if (file.scripts.length > 0) {
    lines.push(`Bundled scripts (tool calls; subject to the permission gate): ${file.scripts.join(", ")}`);
  }
  lines.push("", file.body);
  return lines.join("\n");
}
