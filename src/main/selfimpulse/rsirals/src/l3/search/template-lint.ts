// Template lint: validate prompt templates reference only known slots, keep
// role alignment, and satisfy length/quality floors before entering the
// search population. Prevents wasted evaluations on degenerate workflows.

import type { PromptTemplate, WorkflowGenome } from '../types.js';

export const KNOWN_SLOTS = ['{task}', '{history}', '{scratchpad}', '{role}'] as const;


export interface LintIssue {
  readonly templateId: string;
  readonly role: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export interface LintReport {
  readonly issues: readonly LintIssue[];
  readonly passed: boolean;
  readonly stats: ReadonlyArray<{ templateId: string; role: string; chars: number; slots: readonly string[] }>;
}

const ERROR_RULES = {
  minLength: 20,
  maxLength: 4000,
} as const;

/** Extract all `{slot}` occurrences from a template. */
export function extractSlots(template: string): string[] {
  return [...template.matchAll(/\{[a-zA-Z_]+\}/g)].map((m) => m[0]);
}

/** Lint a single template. */
export function lintTemplate(template: PromptTemplate): readonly LintIssue[] {
  const issues: LintIssue[] = [];
  const slots = extractSlots(template.template);
  const known = new Set<string>(KNOWN_SLOTS);
  const unknown = slots.filter((s) => !known.has(s));
  if (unknown.length > 0) {
    issues.push({
      templateId: template.id,
      role: template.role,
      severity: 'error',
      message: `unknown slots: ${[...new Set(unknown)].join(', ')}`,
    });
  }
  if (template.template.trim().length < ERROR_RULES.minLength) {
    issues.push({
      templateId: template.id,
      role: template.role,
      severity: 'error',
      message: `template too short (${template.template.trim().length} chars, min ${ERROR_RULES.minLength})`,
    });
  }
  if (template.template.length > ERROR_RULES.maxLength) {
    issues.push({
      templateId: template.id,
      role: template.role,
      severity: 'error',
      message: `template too long (${template.template.length} chars, max ${ERROR_RULES.maxLength})`,
    });
  }
  if (template.template.includes('{task}') === false && template.template.includes('{history}') === false) {
    issues.push({
      templateId: template.id,
      role: template.role,
      severity: 'warning',
      message: 'template references neither {task} nor {history}; the role may lose task grounding',
    });
  }
  if (/\bTODO\b|\bFIXME\b|\bXXX\b/.test(template.template)) {
    issues.push({
      templateId: template.id,
      role: template.role,
      severity: 'error',
      message: 'template contains TODO/FIXME markers',
    });
  }
  return issues;
}

/** Lint a full genome: every role should have at least one aligned template. */
export function lintGenome(genome: WorkflowGenome): LintReport {
  const issues: LintIssue[] = [];
  const stats: Array<{ templateId: string; role: string; chars: number; slots: readonly string[] }> = [];
  for (const t of genome.templates) {
    issues.push(...lintTemplate(t));
    stats.push({
      templateId: t.id,
      role: t.role,
      chars: t.template.length,
      slots: [...new Set(extractSlots(t.template))],
    });
  }
  const coveredRoles = new Set(genome.templates.map((t) => t.role));
  for (const role of genome.roles) {
    if (!coveredRoles.has(role.name)) {
      issues.push({
        templateId: '-',
        role: role.name,
        severity: 'error',
        message: `role '${role.name}' has no aligned prompt template`,
      });
    }
  }
  return {
    issues,
    passed: issues.every((i) => i.severity !== 'error'),
    stats,
  };
}

/** Filter a template list down to lint-passing templates (repair-by-drop). */
export function dropFailingTemplates(templates: readonly PromptTemplate[]): readonly PromptTemplate[] {
  return templates.filter((t) => lintTemplate(t).every((i) => i.severity !== 'error'));
}
