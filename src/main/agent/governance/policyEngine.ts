import type {
  ActionClass,
  ActionHistoryEntry,
  CompiledPolicyRule,
  ConversationAllowance,
  PolicyBacktestResult,
  PolicyVerdict,
  SkippedToolNotice
} from './types'

const ACTION_CLASS_KEYWORDS: Array<[RegExp, ActionClass]> = [
  [/\b(delete|remove|drop|wipe|unlink)\b/i, 'delete'],
  [/\b(send|email|mail|post|publish|reply|webhook|slack|telegram)\b/i, 'external_send'],
  [/\b(shell|command|terminal|exec|run|script)\b/i, 'execute'],
  [/\b(write|edit|modify|create|patch|save|move)\b/i, 'write'],
  [/\b(web|fetch|browse|http|url|domain|site)\b/i, 'network'],
  [/\b(search|find|grep|glob)\b/i, 'search'],
  [/\b(read|view|list|inspect)\b/i, 'read']
]

export function classifyToolAction(toolName: string): ActionClass {
  if (/delete_path/.test(toolName)) return 'delete'
  if (/run_command|shell|terminal/.test(toolName)) return 'execute'
  if (/write_file|edit_file|move_path|make_directory/.test(toolName)) return 'write'
  if (/web_fetch|web_search|browser/.test(toolName)) return 'network'
  if (/send|email|webhook|publish/.test(toolName)) return 'external_send'
  if (/search_files|grep/.test(toolName)) return 'search'
  return 'read'
}

/**
 * Plain-English Governance Rule Compiler:
 * Compiles a natural-language policy sentence into a deterministic rule.
 */
export function compilePlainEnglishRule(id: string, rawText: string): CompiledPolicyRule {
  const text = rawText.trim()
  let verdict: PolicyVerdict = 'ask'
  if (/\b(ban|block|deny|forbid|never|prohibit)\b/i.test(text)) {
    verdict = 'deny'
  } else if (/\b(allow|permit|auto-approve|trust)\b/i.test(text)) {
    verdict = 'allow'
  } else if (/\b(ask|confirm|approve|check with)\b/i.test(text)) {
    verdict = 'ask'
  }

  const actionClasses: ActionClass[] = []
  for (const [re, cls] of ACTION_CLASS_KEYWORDS) {
    if (re.test(text) && !actionClasses.includes(cls)) {
      actionClasses.push(cls)
    }
  }
  if (actionClasses.length === 0) {
    actionClasses.push('execute', 'write', 'delete', 'external_send')
  }

  const toolPatterns: string[] = []
  const explicitToolMatches = text.match(/\b[a-z]+_[a-z_]+\b/g)
  if (explicitToolMatches) {
    toolPatterns.push(...explicitToolMatches)
  }

  const targetPatterns: string[] = []
  const domainMatches = text.match(/\b[a-z0-9.-]+\.(com|org|net|io|dev|ai)\b/gi)
  if (domainMatches) {
    targetPatterns.push(...domainMatches.map((d) => d.toLowerCase()))
  }

  return {
    id,
    rawText: text,
    verdict,
    actionClasses,
    toolPatterns,
    targetPatterns,
    createdAt: new Date().toISOString()
  }
}

function ruleMatches(
  rule: CompiledPolicyRule,
  toolName: string,
  actionClass: ActionClass,
  target?: string
): boolean {
  const toolMatch =
    rule.toolPatterns.length === 0 || rule.toolPatterns.some((p) => toolName.includes(p))
  const classMatch = rule.actionClasses.includes(actionClass)
  const targetMatch =
    rule.targetPatterns.length === 0 ||
    (Boolean(target) && rule.targetPatterns.some((p) => target!.toLowerCase().includes(p)))
  return toolMatch && classMatch && targetMatch
}

/**
 * Deny-First Policy Evaluator:
 * Evaluates all active rules with strict deny-always-wins precedence.
 */
export function evaluatePolicyRules(
  rules: CompiledPolicyRule[],
  input: {
    toolName: string
    target?: string
    allowance?: ConversationAllowance
  }
): { verdict: PolicyVerdict; matchedRule?: CompiledPolicyRule; notice?: SkippedToolNotice } {
  const actionClass = classifyToolAction(input.toolName)

  // Check per-conversation allowance token ceiling first
  if (input.allowance) {
    if (input.allowance.revoked) {
      return {
        verdict: 'deny',
        notice: {
          toolName: input.toolName,
          reason: 'Conversation allowance was revoked.'
        }
      }
    }
    if (Date.now() > Date.parse(input.allowance.expiresAt)) {
      return {
        verdict: 'deny',
        notice: {
          toolName: input.toolName,
          reason: 'Conversation allowance expired.'
        }
      }
    }
    if (input.allowance.usedTokens >= input.allowance.maxTokens) {
      return {
        verdict: 'deny',
        notice: {
          toolName: input.toolName,
          reason: 'Conversation token allowance exhausted.'
        }
      }
    }
  }

  let matchedAsk: CompiledPolicyRule | undefined
  let matchedAllow: CompiledPolicyRule | undefined

  for (const rule of rules) {
    if (!ruleMatches(rule, input.toolName, actionClass, input.target)) continue
    if (rule.verdict === 'deny') {
      return {
        verdict: 'deny',
        matchedRule: rule,
        notice: {
          toolName: input.toolName,
          ruleId: rule.id,
          reason: `Blocked by policy rule: "${rule.rawText}"`
        }
      }
    }
    if (rule.verdict === 'ask' && !matchedAsk) matchedAsk = rule
    if (rule.verdict === 'allow' && !matchedAllow) matchedAllow = rule
  }

  if (matchedAsk) {
    return { verdict: 'ask', matchedRule: matchedAsk }
  }
  if (matchedAllow) {
    return { verdict: 'allow', matchedRule: matchedAllow }
  }
  return { verdict: 'allow' }
}

/**
 * Governance Rule Backtester:
 * Simulates a proposed rule against historical actions before enforcement.
 */
export function backtestGovernanceRule(
  rule: CompiledPolicyRule,
  history: ActionHistoryEntry[]
): PolicyBacktestResult {
  let wouldAllow = 0
  let wouldAsk = 0
  let wouldDeny = 0
  const affectedActions: PolicyBacktestResult['affectedActions'] = []

  for (const entry of history) {
    const res = evaluatePolicyRules([rule], {
      toolName: entry.toolName,
      target: entry.target
    })
    if (res.verdict === 'deny') {
      wouldDeny += 1
      affectedActions.push({
        id: entry.id,
        toolName: entry.toolName,
        target: entry.target,
        verdict: 'deny'
      })
    } else if (res.verdict === 'ask') {
      wouldAsk += 1
      affectedActions.push({
        id: entry.id,
        toolName: entry.toolName,
        target: entry.target,
        verdict: 'ask'
      })
    } else {
      wouldAllow += 1
    }
  }

  return {
    rule,
    totalEvaluated: history.length,
    wouldAllow,
    wouldAsk,
    wouldDeny,
    affectedActions
  }
}
