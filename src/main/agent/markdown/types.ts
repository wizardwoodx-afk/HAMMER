/**
 * A markdown agent spec: one `agents/*.md` file (or a root/system spec).
 *
 * The frontmatter is the machine-readable contract the loader validates and
 * the runtime uses; the body is the role's prose. Workflows are the same
 * shape with `kind: workflow` and a step list in the body.
 */
export type MarkdownAgentKind = 'role' | 'workflow' | 'root'

export interface MarkdownAgentSpec {
  readonly id: string
  readonly title: string
  readonly department: string
  readonly reportsTo: string
  readonly autonomy: string
  readonly riskCeiling: string
  readonly kind: MarkdownAgentKind
  readonly tools: readonly string[]
  readonly mission: string
  readonly successCriteria: readonly string[]
  /** The prose body after the frontmatter, verbatim apart from trimming. */
  readonly body: string
  readonly source: string
  readonly filePath: string
}

export interface MarkdownAgentSummary {
  readonly id: string
  readonly title: string
  readonly department: string
  readonly kind: MarkdownAgentKind
  readonly tools: readonly string[]
  readonly mission: string
  readonly autonomy: string
  readonly riskCeiling: string
  readonly filePath: string
}