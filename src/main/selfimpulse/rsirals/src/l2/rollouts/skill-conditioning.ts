/**
 * Skill-conditioning for rollouts: injects retrieved L1 skills into the system
 * prompt (SAGE §"skill-integrated rollouts"). Also extracts which skills were
 * actually *used* from a finished trajectory — reuse, not availability, earns
 * the Eq.1 bonus.
 */
import type { Skill, SkillConditioning, RolloutTurn } from '../types.js';

const SKILL_HEADER = '## Available Skills (use via skill tools when helpful)';
const USED_SKILL_PATTERN = /skill[_-]?call|use_skill|skill\.apply|"skillId"\s*:\s*"([^"]+)"/i;

export function formatSkillBody(skill: Skill): string {
  const kind = skill.kind ?? 'generic';
  const version = skill.version ?? 1;
  const body = skill.body ?? (skill as unknown as { content?: string }).content ?? '';
  const tags = skill.tags ?? [];
  const lines = [
    `### Skill: ${skill.name} (id=${skill.id}, kind=${kind}, v${version})`,
    skill.description ? `Description: ${skill.description}` : '',
    body,
    tags.length > 0 ? `Tags: ${tags.join(', ')}` : '',
  ].filter((l) => l.length > 0);
  return lines.join('\n');
}

/** Builds the skill section appended to the system prompt. */
export function buildSkillPromptSection(skills: readonly Skill[]): string {
  if (skills.length === 0) return '';
  const bodies = skills.map(formatSkillBody).join('\n\n');
  return `${SKILL_HEADER}\n\n${bodies}`;
}

/** Builds few-shot prefix exemplar framing for a skill. */
export function buildSkillFewshot(skill: Skill, taskPrompt: string): RolloutTurn {
  return {
    role: 'user',
    content: `Example: previously you solved a similar task using skill "${skill.name}". Reference body:\n${formatSkillBody(skill)}\nNow solve: ${taskPrompt}`,
    tokenCount: estimateTokens(skill.body + taskPrompt),
  };
}

/**
 * Injects conditioning into an existing conversation. `system-prompt` mode
 * patches the first system turn; `fewshot-prefix` inserts exemplar user turns
 * after the system turn.
 */
export function applyConditioning(
  turns: readonly RolloutTurn[],
  conditioning: SkillConditioning,
): RolloutTurn[] {
  if (conditioning.skills.length === 0) return [...turns];
  const out: RolloutTurn[] = [...turns];
  if (conditioning.mode === 'system-prompt') {
    const section = buildSkillPromptSection(conditioning.skills);
    if (out.length > 0 && out[0].role === 'system') {
      out[0] = { ...out[0], content: `${out[0].content}\n\n${section}` };
    } else {
      out.unshift({ role: 'system', content: section, tokenCount: estimateTokens(section) });
    }
    return out;
  }
  // fewshot-prefix mode
  const prefix: RolloutTurn[] = [];
  for (const skill of conditioning.skills) {
    prefix.push(buildSkillFewshot(skill, ''));
  }
  const insertAt = out.length > 0 && out[0].role === 'system' ? 1 : 0;
  out.splice(insertAt, 0, ...prefix);
  return out;
}

/**
 * Detects skills actually invoked within a trajectory (skill-tool calls in
 * assistant turns) — required by SAGE Eq.1: the bonus needs *reuse*.
 */
export function extractSkillsUsed(turns: readonly RolloutTurn[]): string[] {
  const used = new Set<string>();
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue;
    for (const call of turn.toolCalls ?? []) {
      const m = call.name.match(USED_SKILL_PATTERN) ?? call.argumentsJson.match(USED_SKILL_PATTERN);
      if (!m) continue;
      if (m[1]) {
        used.add(m[1]);
        continue;
      }
      // fall back to the declared skill id inside arguments
      try {
        const args = JSON.parse(call.argumentsJson) as { skillId?: string; skill_id?: string };
        const id = args.skillId ?? args.skill_id;
        if (typeof id === 'string') used.add(id);
      } catch {
        // invalid tool JSON is penalized by the format verifier, not here
      }
    }
    // textual references count as soft reuse signals
    const textMatch = turn.content.match(/skill[,:]?\s*(?:id[=:\s]*)?([a-zA-Z0-9_-]{3,})/i);
    if (textMatch?.[1]) used.add(textMatch[1]);
  }
  return [...used];
}

export function intersectConditionedSkills(
  conditioning: SkillConditioning | undefined,
  used: readonly string[],
): string[] {
  if (!conditioning) return [];
  const available = new Set(conditioning.skills.map((s) => s.id));
  return used.filter((u) => available.has(u));
}

export function estimateTokens(text: string): number {
  // ~4 chars/token heuristic; exact counts come from ModelClient usage fields.
  return Math.ceil(text.length / 4);
}
