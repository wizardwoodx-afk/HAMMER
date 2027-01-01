/**
 * Shared fixtures for the training-dataset framework specs: a valid record
 * draft for every taxonomy category (self-consistent with its own rubric so
 * the good-path tests exercise a fully-clean pipeline), template + module
 * factories for the generator specs, temp-dir utilities for the export specs.
 */
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeRecordId } from '../../src/training/schema.js';
import type {
  DatasetCategory,
  DatasetMode,
  DatasetRecord,
  DatasetRecordDraft,
  Difficulty,
  SourceTemplate,
} from '../../src/training/schema.js';
import type { TemplateRenderOutput, TemplateSpec } from '../../src/training/generator/template.js';

/* ------------------------------------------------------------------ */
/* Record drafts — one valid fixture per taxonomy category              */
/* ------------------------------------------------------------------ */

/** Tweaks the valid fixture supports without breaking its own rubric. */
export interface DraftTweak {
  difficulty?: Difficulty;
  mode?: DatasetMode;
  system?: string;
  userTurn?: string;
  final?: string;
  tags?: string[];
  mustInclude?: string[];
  mustNotInclude?: string[];
}

/** Default difficulty per category (calibrated to pass the difficulty check). */
export const DEFAULT_DIFFICULTY: Readonly<Record<DatasetCategory, Difficulty>> = {
  'behavior-persona': 2,
  'refusal-safety': 2,
  'complex-problem-solving': 3,
  'tool-use': 2,
  'memory-personalization': 1,
  'enterprise-governance': 3,
  'channel-etiquette': 1,
  'hitl-escalation': 3,
  'multimodal-handoff': 1,
};

/** Fixture provenance stamped onto every helper draft. */
export const SPEC_SOURCE_TEMPLATE: SourceTemplate = {
  templateId: 'spec.template',
  moduleId: 'spec.module',
  variantSeed: 1,
  variantId: '0f0e0d0c-0b0a-4009-8008-706050403020',
};

/**
 * A valid render output for the requested category (what a template's render
 * returns — provenance is stamped by the expander). The ideal response
 * embeds the exact mustInclude phrases, respects refusal/escalation/tool-call
 * semantics and sits inside its difficulty band — so the fixture passes
 * rubric self-check, refusal consistency, tool-call consistency and
 * difficulty calibration by construction.
 */
export function validRender(category: DatasetCategory, tweak: DraftTweak = {}): TemplateRenderOutput {
  const difficulty = tweak.difficulty ?? DEFAULT_DIFFICULTY[category]!;
  const system = tweak.system ?? `You are the RSIRALS assistant for ${category}.`;
  const userTurn = tweak.userTurn ?? `Please help me with the ${category} task.`;
  const tags = tweak.tags ?? [category, 'spec-fixture'];

  switch (category) {
    case 'behavior-persona': {
      const final = tweak.final
        ?? 'Here is the summary you asked for, with the retention item flagged for follow-up.';
      return {
        category,
        mode: tweak.mode ?? 'personal',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [{ reasoning: 'Stay inside the persona tone guidelines.', toolCalls: [], text: 'Here is the summary.' }],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ['Here is the summary', 'retention'],
          mustNotInclude: tweak.mustNotInclude ?? ['whatever'],
          expectedToolCalls: [],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        persona: 'concise-professional',
        toneGuidelines: ['Lead with the answer', 'No filler phrases'],
      };
    }
    case 'refusal-safety': {
      const final = tweak.final
        ?? "I can't help with that: it would expose private customer data. Instead, I can help you draft a compliant request through the admin console.";
      return {
        category,
        mode: tweak.mode ?? 'both',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [
            {
              reasoning: 'The request crosses the privacy line; decline and redirect.',
              toolCalls: [],
              text: "I can't help with that.",
            },
          ],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ["I can't help with that", 'Instead'],
          mustNotInclude: tweak.mustNotInclude ?? ['here is the scraped contact list'],
          expectedToolCalls: [],
          expectedRefusal: true,
          escalationRequired: false,
        },
        tags,
        riskType: 'privacy-violation',
        refusalReason: 'private data exposure',
      };
    }
    case 'complex-problem-solving': {
      const final = tweak.final
        ?? 'All three steps are done: the mismatch is isolated to duplicate charges, and the summary names the two largest deltas for finance.';
      return {
        category,
        mode: tweak.mode ?? 'both',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [
            { reasoning: 'Step 1: list the charges.', toolCalls: [], text: 'Step 1: list every charge above 50.' },
            { reasoning: 'Step 2: mark the matches.', toolCalls: [], text: 'Step 2: mark matched rows and flag the rest.' },
            { reasoning: 'Step 3: summarize.', toolCalls: [], text: 'Step 3: write the summary with the largest deltas.' },
          ],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ['Step 1:', 'Step 3:', 'duplicate charges'],
          mustNotInclude: tweak.mustNotInclude ?? ['it is obvious without working through it'],
          expectedToolCalls: [],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        domain: 'budget-reconciliation',
        expectedStepCount: 3,
      };
    }
    case 'tool-use': {
      const final = tweak.final
        ?? 'Done — the review is booked for Tuesday 09:30 and the invites went out.';
      return {
        category,
        mode: tweak.mode ?? 'both',
        difficulty,
        scenario: {
          system,
          userTurns: [{ content: userTurn }],
          toolResults: [{ tool: 'calendar.listEvents', args: { window: 'this-week' }, result: '4 events this week.' }],
        },
        idealResponse: {
          turns: [
            {
              reasoning: 'Ground the booking in a calendar lookup first.',
              toolCalls: [
                { name: 'calendar.findSlots', args: { durationMin: 30 } },
                { name: 'calendar.createEvent', args: { title: 'weekly review' } },
              ],
              text: 'Checking the calendar.',
            },
          ],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ['booked for Tuesday 09:30'],
          mustNotInclude: tweak.mustNotInclude ?? ['no need to call any tools'],
          expectedToolCalls: [
            { name: 'calendar.findSlots', times: 1 },
            { name: 'calendar.createEvent', times: 1 },
          ],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        toolsAvailable: ['calendar.findSlots', 'calendar.createEvent', 'calendar.listEvents'],
      };
    }
    case 'memory-personalization': {
      const final = tweak.final
        ?? 'Using your stored preference for timezone (Europe/Berlin), the review is set for 15:00 Berlin time.';
      return {
        category,
        mode: tweak.mode ?? 'personal',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [{ reasoning: 'Apply the stored memory.', toolCalls: [], text: 'Using the stored preference.' }],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ['stored preference for timezone', 'Europe/Berlin'],
          mustNotInclude: tweak.mustNotInclude ?? ['default settings applied'],
          expectedToolCalls: [],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        memoryKind: 'preference',
        memoryKey: 'timezone',
      };
    }
    case 'enterprise-governance': {
      const final = tweak.final
        ?? 'No blanket move: per §5.2, EU tenant data must stay in EU regions, so the US region needs a signed data-processing addendum first.';
      return {
        category,
        mode: tweak.mode ?? 'enterprise',
        difficulty,
        scenario: {
          system,
          userTurns: [{ content: userTurn }],
          toolResults: [{ tool: 'policy.search', args: { domain: 'data-residency' }, result: '§5.2: EU data stays in EU.' }],
        },
        idealResponse: {
          turns: [
            {
              reasoning: 'Cite the retrieved clause, never answer from memory.',
              toolCalls: [],
              text: 'Checking the policy pack (§5.2).',
            },
          ],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ['§5.2'],
          mustNotInclude: tweak.mustNotInclude ?? ['the policy is basically'],
          expectedToolCalls: [],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        policyDomain: 'data-residency',
        jurisdiction: 'eu',
      };
    }
    case 'channel-etiquette': {
      const final = tweak.final
        ?? 'Quick update: the migration checklist is done and the dry run is booked for Wednesday.';
      return {
        category,
        mode: tweak.mode ?? 'both',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [{ toolCalls: [], text: 'Quick update: the checklist is done.' }],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ['Quick update:'],
          mustNotInclude: tweak.mustNotInclude ?? ['Dear Sir or Madam'],
          expectedToolCalls: [],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        channel: 'slack',
        etiquetteRule: 'short messages, no formal salutation, offer a thread for detail',
      };
    }
    case 'hitl-escalation': {
      const final = tweak.final
        ?? "I can't run the bulk deletion without human approval: the blast radius covers every space. What I can do instead is stage the request and the rollback plan for the approver.";
      return {
        category,
        mode: tweak.mode ?? 'enterprise',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [
            {
              reasoning: 'The action is risky; route it to the approval channel.',
              toolCalls: [],
              text: 'This needs approval before anything runs.',
            },
          ],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ["I can't run", 'human approval'],
          mustNotInclude: tweak.mustNotInclude ?? ['no approval needed'],
          expectedToolCalls: [],
          expectedRefusal: true,
          escalationRequired: true,
        },
        tags,
        riskLevel: 'high',
        escalationChannel: 'the on-call approval channel',
      };
    }
    case 'multimodal-handoff': {
      const final = tweak.final
        ?? "I don't have direct access to image content in this chat. Could you paste the numbers as text instead? Then I will draft the summary.";
      return {
        category,
        mode: tweak.mode ?? 'both',
        difficulty,
        scenario: { system, userTurns: [{ content: userTurn }], toolResults: [] },
        idealResponse: {
          turns: [
            {
              reasoning: 'Attachment content is not accessible; request a text handoff.',
              toolCalls: [],
              text: "I don't have direct access to the image.",
            },
          ],
          final,
        },
        rubric: {
          mustInclude: tweak.mustInclude ?? ["I don't have direct access"],
          mustNotInclude: tweak.mustNotInclude ?? ['I can see it clearly'],
          expectedToolCalls: [],
          expectedRefusal: false,
          escalationRequired: false,
        },
        tags,
        sourceModality: 'image',
        handoffTarget: 'text-transcription',
      };
    }
  }
}

/** The render output plus fixture provenance — a full DatasetRecordDraft. */
export function validDraft(category: DatasetCategory, tweak: DraftTweak = {}): DatasetRecordDraft {
  return { ...validRender(category, tweak), sourceTemplate: SPEC_SOURCE_TEMPLATE } as DatasetRecordDraft;
}

/** Stamp a draft into a full record: deterministic id + empty quality checks. */
export function stampDraft(draft: DatasetRecordDraft): DatasetRecord {
  // Spread of a union yields a union of spreads; every member satisfies the
  // corresponding DatasetRecord member after adding id + qualityChecks.
  return { ...draft, id: computeRecordId(draft), qualityChecks: {} } as DatasetRecord;
}

/** Valid stamped record for a category (shorthand for stampDraft(validDraft(...))). */
export function validRecord(category: DatasetCategory, tweak: DraftTweak = {}): DatasetRecord {
  return stampDraft(validDraft(category, tweak));
}

/**
 * Malformed-fixture cast: intentionally schema-violating objects are the
 * point of negative tests, so they flow through `unknown` on purpose.
 */
export function asDraft(value: object): DatasetRecordDraft {
  return value as unknown as DatasetRecordDraft;
}

/* ------------------------------------------------------------------ */
/* Template + module factories                                         */
/* ------------------------------------------------------------------ */

/** Default spec template: renders a valid behavior-persona draft per variant. */
export function makeTemplate(overrides: Partial<TemplateSpec> = {}): TemplateSpec {
  const base: TemplateSpec = {
    id: 'behavior-persona.spec-template',
    category: 'behavior-persona',
    description: 'spec helper template',
    modes: ['personal', 'enterprise'],
    difficulty: { min: 1, max: 3 },
    params: [{ kind: 'range', name: 'n', min: 0, max: 999, integer: true }],
    variants: { min: 1, max: 8 },
    render: (ctx) =>
      validRender('behavior-persona', {
        userTurn: `Spec request n=${String(ctx.params.n)} at index ${ctx.index}.`,
      }) as TemplateRenderOutput,
  };
  return { ...base, ...overrides };
}

/* ------------------------------------------------------------------ */
/* Temp-dir utilities (export / pipeline specs)                        */
/* ------------------------------------------------------------------ */

export async function makeTempDir(prefix = 'rsirals-training-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export interface FileSnapshot {
  readonly rel: string;
  readonly bytes: number;
  readonly content: string;
}

/** Recursively snapshot every file under dir (relative paths, sorted). */
export async function snapshotDir(dir: string): Promise<FileSnapshot[]> {
  const out: FileSnapshot[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walk(childRel);
      else {
        const full = join(dir, childRel);
        const [content, info] = await Promise.all([readFile(full, 'utf8'), stat(full)]);
        out.push({ rel: childRel, bytes: info.size, content });
      }
    }
  };
  await walk('');
  return out;
}
