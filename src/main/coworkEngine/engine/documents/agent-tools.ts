/**
 * Documents agent tool — `documents.render`.
 *
 * Bridges the document compiler to the engine tool contract. The tool validates
 * its request at the boundary, forwards to the compiler and returns a bounded
 * excerpt of the compiled output together with its correlation id and any
 * non-fatal render warnings.
 */

import { z } from 'zod';
import type { ToolContext, ToolDefinition, ToolResult } from '../shared/tool';
import {
  DOCUMENT_OUTPUT_FORMATS,
  type DocumentOutputFormat,
} from '../shared/domainConstants';
import { compiler, type CompileDeps } from './compiler';
import { findDocumentTemplate } from './templates';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const OUTPUT_EXCERPT_CHARS = 1_200;
const MAX_NARRATIVE_SECTIONS = 4;
const NARRATIVE_PROMPT_MAX = 600;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const narrativeSectionSchema = z
  .object({
    placeholder: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'placeholder must be a plain identifier key'),
    prompt: z.string().min(1).max(NARRATIVE_PROMPT_MAX),
  })
  .strict();

const documentsRenderArgsSchema = z
  .object({
    templateSlug: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    data: z.record(z.string(), z.unknown()),
    format: z.enum(DOCUMENT_OUTPUT_FORMATS).optional(),
    narrativeSections: z.array(narrativeSectionSchema).max(MAX_NARRATIVE_SECTIONS).optional(),
  })
  .strict();

type DocumentsRenderArgs = z.infer<typeof documentsRenderArgsSchema>;

/** Result carried back to the executor for a successful render. */
export interface DocumentsRenderResult {
  /** Bounded, human-readable summary of the compiled document. */
  readonly output: string;
  /** Correlation id of the compile that produced the document. */
  readonly jobId: string;
  /** Format the document was compiled into. */
  readonly format: DocumentOutputFormat;
  /** Non-fatal render warnings surfaced by the compiler. */
  readonly warnings: ReadonlyArray<string>;
}

/** Optional collaborators shared with the compiler. */
export type DocumentsToolDeps = CompileDeps;

/** Trim text to a bounded excerpt, marking truncation with an ellipsis. */
function capText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

// ---------------------------------------------------------------------------
// Tool factory
// ---------------------------------------------------------------------------

/**
 * Build `documents.render` with an optional narrative completer.
 *
 * Without a completer the pipeline still compiles: requested narrative
 * sections degrade to a placeholder and a warning instead of failing the run.
 */
export function createDocumentsRenderTool(
  deps: DocumentsToolDeps = {},
): ToolDefinition<DocumentsRenderArgs, DocumentsRenderResult> {
  return {
    name: 'documents.render',
    version: '1.0.0',
    description: [
      'Render a named document template with a JSON data object into a compiled',
      'document. Use it for reports, digests, postmortems, briefs and summaries',
      'where the body follows a known structure. Supply templateSlug, title and',
      'a non-empty data object; format may be markdown, html or text. Optional',
      'narrativeSections synthesize extra prose when a completion transport is',
      'wired. Example:',
      'documents.render({"templateSlug":"meeting-notes","title":"Standup","data":{...}})',
    ].join(' '),
    resultDoc:
      '{output, jobId, format, warnings} — output is a bounded excerpt of the compiled document, jobId correlates the compile, warnings lists non-fatal render issues',
    riskLevel: 'low',
    readOnly: true,
    schema: documentsRenderArgsSchema,
    execute: async (args: DocumentsRenderArgs, _ctx: ToolContext): Promise<ToolResult<DocumentsRenderResult>> => {
      const parsed = documentsRenderArgsSchema.safeParse(args);
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        return {
          ok: false,
          error: {
            code: 'INVALID_INPUT',
            message: first?.message ?? 'invalid documents.render arguments',
          },
        };
      }

      const input = parsed.data;
      const template = findDocumentTemplate(input.templateSlug);
      if (template === null) {
        return {
          ok: false,
          error: {
            code: 'DOCUMENT_TEMPLATE_NOT_FOUND',
            message: `No document template '${input.templateSlug}' exists in the library.`,
          },
        };
      }

      const compiled = await compiler.compile(
        {
          workspaceId: 'documents',
          templateSlug: input.templateSlug,
          title: input.title,
          data: input.data,
          format: input.format,
          narrativeSections: input.narrativeSections,
        },
        deps,
      );
      if (!compiled.ok) {
        return {
          ok: false,
          error: { code: compiled.error.code, message: compiled.error.message },
        };
      }

      const { jobId, output, format, warnings } = compiled.value;
      const warningNote =
        warnings.length > 0
          ? `\n(${warnings.length} render warning(s): ${warnings.slice(0, 3).join('; ')})`
          : '';
      const summary = [
        `Compiled document '${input.title}' (${format}) — job ${jobId}.`,
        '',
        capText(output, OUTPUT_EXCERPT_CHARS),
        warningNote,
      ].join('\n');

      return {
        ok: true,
        result: { output: summary, jobId, format, warnings },
      };
    },
  };
}

/** Default tool instance; narratives degrade when no completer is supplied. */
export const documentsRenderTool = createDocumentsRenderTool();

/** Tool list alias retained for callers that expect a collection. */
export const documentsRenderTools: ReadonlyArray<ToolDefinition<DocumentsRenderArgs, DocumentsRenderResult>> = [
  documentsRenderTool,
];

/** All document agent tools exposed by this module. */
export const documentsAgentTools: ReadonlyArray<ToolDefinition<DocumentsRenderArgs, DocumentsRenderResult>> = [
  documentsRenderTool,
];
