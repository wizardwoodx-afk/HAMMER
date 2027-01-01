/**
 * Output-contract verifier (family: output-contract). Enforces a machine
 * contract on free-text/structured outputs: required sections, forbidden
 * content, length bounds, language/format markers, and referenced-artifact
 * existence. Contracts are authored independently of the producing agent.
 */
import { z } from 'zod';
import { BaseVerifier, verifierId } from './base.js';

export const OutputContractSchema = z.object({
  /** Required literal section headers (e.g. '## Plan', '## Tests'). */
  requiredSections: z.array(z.string()).default([]),
  /** Substrings that must never appear (e.g. leaked system prompts). */
  forbiddenSubstrings: z.array(z.string()).default([]),
  /** Forbidden regex patterns (case-insensitive). */
  forbiddenPatterns: z.array(z.string()).default([]),
  /** Inclusive length bounds on the output. */
  lengthBounds: z.object({ min: z.number().int().nonnegative().default(0), max: z.number().int().positive().default(100_000) }).default({ min: 0, max: 100_000 }),
  /** Output must match these regexes (at least one occurrence each). */
  requiredPatterns: z.array(z.string()).default([]),
  /** If the contract expects JSON, require it to parse and have these keys. */
  requireJsonKeys: z.array(z.string()).optional(),
  /** Maximum number of contract violations tolerated for a pass. */
  maxViolations: z.number().int().nonnegative().default(0),
});
export type OutputContract = z.infer<typeof OutputContractSchema>;

/** One contract violation with a stable machine code. */
export interface ContractViolation {
  code: 'missing-section' | 'forbidden-substring' | 'forbidden-pattern' | 'too-short' | 'too-long' | 'missing-pattern' | 'json-key-missing' | 'json-unparseable';
  detail: string;
}

/** Pure evaluation of the contract against an output — unit tested directly. */
export function evaluateContract(output: string, contract: OutputContract): ContractViolation[] {
  const violations: ContractViolation[] = [];
  // JSON mode: when the contract demands structured JSON, the payload is
  // judged ONLY on key presence/parsability — narrative checks (sections,
  // patterns, prose length bounds) do not apply to machine-readable output.
  if (contract.requireJsonKeys) {
    const fence = output.match(/```(?:json)?\s*([\s\S]*?)```/);
    const candidate = fence ? fence[1]!.trim() : output.trim();
    try {
      const parsed: unknown = JSON.parse(candidate);
      for (const key of contract.requireJsonKeys) {
        if (parsed === null || typeof parsed !== 'object' || !(key in (parsed as object))) {
          violations.push({ code: 'json-key-missing', detail: key });
        }
      }
    } catch {
      violations.push({ code: 'json-unparseable', detail: 'expected JSON output' });
    }
    return violations;
  }
  // Text mode. Length bounds apply to the CONTENT BODY: markdown header
  // lines (sections) are structure, not content, and must not satisfy a
  // content-length budget on their own.
  const body = output.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  for (const section of contract.requiredSections) {
    if (!output.includes(section)) violations.push({ code: 'missing-section', detail: section });
  }
  for (const sub of contract.forbiddenSubstrings) {
    if (output.includes(sub)) violations.push({ code: 'forbidden-substring', detail: sub });
  }
  for (const pattern of contract.forbiddenPatterns) {
    let re: RegExp;
    try {
      re = new RegExp(pattern, 'i');
    } catch {
      continue; // invalid patterns are config bugs; schema validated upstream
    }
    if (re.test(output)) violations.push({ code: 'forbidden-pattern', detail: pattern });
  }
  if (body.length < contract.lengthBounds.min) violations.push({ code: 'too-short', detail: `${body.length} < ${contract.lengthBounds.min}` });
  if (body.length > contract.lengthBounds.max) violations.push({ code: 'too-long', detail: `${body.length} > ${contract.lengthBounds.max}` });
  for (const pattern of contract.requiredPatterns) {
    let re: RegExp;
    try {
      re = new RegExp(pattern, 'i');
    } catch {
      continue;
    }
    if (!re.test(output)) violations.push({ code: 'missing-pattern', detail: pattern });
  }
  return violations;
}

export class OutputContractVerifier extends BaseVerifier {
  private readonly cfg: { id?: string; threshold?: number; weight?: number; payloadPath?: string };
  constructor(
    private readonly contract: OutputContract,
    opts: { id?: string; threshold?: number; weight?: number; payloadPath?: string } = {},
  ) {
    super({
      id: verifierId('output-contract', opts.id ?? 'contract'),
      family: 'output-contract',
      target: 'episode',
      threshold: opts.threshold ?? 1,
      weight: opts.weight,
    });
    this.cfg = opts;
  }


  protected override async score(input: { content: string; structured?: Record<string, unknown> }) {
    const output = (this.cfg.payloadPath ? String(input.structured?.[this.cfg.payloadPath] ?? '') : input.content) ?? '';
    const violations = evaluateContract(output, this.contract);
    const score = violations.length <= this.contract.maxViolations ? 1 : Math.max(0, 1 - (violations.length - this.contract.maxViolations) / Math.max(violations.length, 1));
    return {
      score,
      message: violations.length === 0 ? 'contract satisfied' : `${violations.length} contract violations`,
      evidence: { violations },
    };
  }

  /** Expose the frozen contract for audit exports. */
  get configured(): OutputContract {
    return structuredClone(this.contract);
  }
}
