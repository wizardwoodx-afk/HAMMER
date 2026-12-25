import type { Task } from '@shared/types'

/**
 * Declarative skill-selection table: every row maps one real skill id (its
 * SKILL.md exists in the user root, the bundled root or the read-only library)
 * onto the signals that mean this turn needs it — a tool the model has been
 * using, an intent verb in the request, or a file/artifact extension.
 */
export interface AutoSkillTrigger {
  /** Verified against disk by skillService.autoPromptIndex before anything is injected. */
  skillId: string
  /** Short human-readable reason printed on the prompt line. */
  label: string
  toolNames?: string[]
  toolPrefixes?: string[]
  intent?: RegExp
  fileExtensions?: string[]
}

export interface SkillSelectionSignals {
  /** Task title + objective + the latest user message, raw case. */
  intentText: string
  /** Tools already used in this task's steps — the clearest "about to use again" signal. */
  toolNames: string[]
  /** Attachment and artifact filenames for this task. */
  fileNames: string[]
}

export interface AutoSkillMatch {
  skillId: string
  label: string
  score: number
}

/** Tier-capped host (~16K input tokens/min): at most three short index lines per turn. */
export const MAX_AUTO_SKILLS = 3

export const AUTO_SKILL_TRIGGERS: readonly AutoSkillTrigger[] = [
  {
    skillId: 'si-tls-browser-action-verification',
    label: 'browser work',
    toolPrefixes: ['browser_', 'stage_'],
    intent: /(browsing|web ?site|web ?page|navigate to|open (?:this|a|the|https?:)|\bscrape|click (?:a|the) button|fill (?:a|the|out) (?:the )?form|\burl\b|https?:\/\/)/
  },
  {
    skillId: 'web-intelligence-search',
    label: 'live web lookup',
    toolNames: ['web_search', 'browser_stealth_search', 'firecrawl_scrape_docs', 'firecrawl_crawl_docs', 'firecrawl_map_docs'],
    intent: /(search the web|look (?:this|it|them)? ?up|find online|what'?s new|current (?:news|prices|version))/
  },
  {
    skillId: 'sourced-research-brief',
    label: 'research request',
    intent: /(research|find out|compare (?:the )?(?:options|alternatives|products)|state of the art|who (?:wins|is better))/
  },
  {
    skillId: 'executive-presentation-designer',
    label: 'deck or slides',
    toolNames: ['create_presentation'],
    intent: /(pptx|slide ?deck|slides|presentation|keynote|pitch)/,
    fileExtensions: ['.pptx']
  },
  {
    skillId: 'financial-spreadsheet-architect',
    label: 'spreadsheet',
    toolNames: ['create_spreadsheet', 'studio_spreadsheet_op'],
    intent: /(xlsx|spreadsheet|workbook|ledger|financial model|forecast model|pivot)/,
    fileExtensions: ['.xlsx', '.xls', '.csv']
  },
  {
    skillId: 'match-my-writing-style',
    label: "written output in the user's voice",
    intent: /(e-?mail|memo|newsletter|blog post|announcement|linkedin post|draft (?:a|an|the|my)|reply to|respond to)/
  },
  {
    skillId: 'si-doc-office-document-export',
    label: 'office document deliverable',
    toolNames: ['create_document', 'convert_document'],
    intent: /(docx|word document)/,
    fileExtensions: ['.docx']
  },
  {
    skillId: 'si-doc-pdf-production',
    label: 'pdf production',
    toolNames: ['create_pdf', 'studio_manipulate_pdf', 'convert_document'],
    intent: /\bpdf\b/,
    fileExtensions: ['.pdf']
  },
  {
    skillId: 'os-kinetic-actuation',
    label: 'driving the real screen',
    toolPrefixes: ['computer_'],
    toolNames: ['cowork_kinetic_actuate', 'rook_gui_actuate'],
    intent: /(my screen|my desktop|on (?:my|the) screen|press keys into)/
  },
  {
    skillId: 'si-vis-visual-brief-translation',
    label: 'open design brief',
    intent: /(art direction|visual identity|(?:logo|poster|banner)|(?:design|redesign) (?:a|the|this|my) [\w -]*(?:page|site|hero|brand|visual|logo|poster|banner))/
  },
  {
    skillId: 'motion-design',
    label: 'ui motion',
    intent: /(motion design|easing|micro-interaction|choreograph|stagger)/
  },
  {
    skillId: 'animation-performance',
    label: 'animation performance',
    intent: /(60fps|frame ?rate|jank(?:y)?|stutter|dropped frames|animation is slow)/
  }
]

export function skillSignals(task: Task, lastUser: string): SkillSelectionSignals {
  const messages = task.messages ?? []
  return {
    intentText: [task.title ?? '', task.objective ?? '', lastUser].join('\n'),
    toolNames: (task.steps ?? []).map((step) => step.tool),
    fileNames: [
      ...messages.flatMap((message) => (message.attachments ?? []).map((file) => file.name)),
      ...(task.artifacts ?? []).map((artifact) => artifact.name)
    ]
  }
}

/** Pure and ranked: tool evidence outranks artifact evidence, which outranks loose intent. */
export function matchAutoSkillIds(signals: SkillSelectionSignals): AutoSkillMatch[] {
  const text = signals.intentText.toLowerCase()
  const files = signals.fileNames.map((name) => name.toLowerCase())
  const matches: AutoSkillMatch[] = []
  for (const trigger of AUTO_SKILL_TRIGGERS) {
    let score = 0
    if (trigger.toolNames?.some((name) => signals.toolNames.includes(name))) score += 3
    if (trigger.toolPrefixes?.some((prefix) => signals.toolNames.some((name) => name.startsWith(prefix)))) score += 3
    if (trigger.fileExtensions?.some((ext) => files.some((name) => name.endsWith(ext)))) score += 2
    if (trigger.intent?.test(text)) score += 2
    if (score > 0) matches.push({ skillId: trigger.skillId, label: trigger.label, score })
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, MAX_AUTO_SKILLS)
}
