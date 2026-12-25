/**
 * Documents pipeline barrel.
 *
 * Pipeline stages: bind → narrate → render → compile → convert.
 *
 *   bind      data and template paths are validated against each other before
 *             a single byte renders (DOCUMENT_DATA_INVALID carries the list)
 *   narrate   optional LLM narrative sections are synthesized into the data
 *             bag (degrade to '[narrative unavailable]' + warning, never a
 *             hard failure)
 *   render    the template engine walks its AST: {{var}} paths, {{#each}}
 *             loops with @index/@first/@last, {{#if}}/{{else}} conditionals,
 *             {{{raw}}} passthrough, partials and a filter library
 *   compile   markdown post-processing (TOC injection, generated-at footer)
 *   convert   markdown → html (real converter) or → text (structure-preserving
 *             strip) per the requested format
 */

export { compiler, markdownToHtml, markdownToText } from './compiler';
export type {
  CompileInput,
  CompileOutput,
  CompileDeps,
  NarrativeCompleter,
  NarrativeSection,
} from './compiler';
export type { DocumentOutputFormat } from '../shared/domainConstants';

export {
  renderTemplate,
  renderTemplateDetailed,
  validateTemplate,
  registerPartial,
  resolveDataPath,
  TEMPLATE_FILTER_NAMES,
  escapeDocumentText,
} from './template-engine';
export type { TemplateWarning, RenderDetail } from './template-engine';

export {
  barChart,
  lineChart,
  pieChart,
  radarChart,
  scatterChart,
  fromTable,
  validateSpec,
  specToMarkdownBlock,
  CHART_PALETTE,
} from './charts';
export type { ChartSpec, ChartType, ChartDataset, ChartOptions } from './charts';

export { markdown, slugifyHeading, splitLines, splitTableRow, parseAlignmentRow } from './markdown';
export type { TocEntry, TableBlock, FootnoteDef, MarkdownStats, DiffSummary, Align } from './markdown';

export { DOCUMENT_TEMPLATES, findDocumentTemplate, documentTemplateSlugs } from './templates';
export type { DocumentTemplate } from './templates';

export {
  documentsAgentTools,
  documentsRenderTool,
  documentsRenderTools,
  createDocumentsRenderTool,
} from './agent-tools';
export type { DocumentsRenderResult, DocumentsToolDeps } from './agent-tools';

export { domainError, Errors, err, ok } from './types';
export type { DomainError, ErrorCode, Result } from './types';
