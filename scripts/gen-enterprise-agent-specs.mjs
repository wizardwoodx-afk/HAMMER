/**
 * Generate the app's markdown-defined enterprise agent roster from the
 * SelfImpulse Enterprise Agents Platform zip.
 *
 * The zip's `src/agents/roles.ts` is the source of truth for the 54 governed
 * roles. This script turns each catalog entry into a human-readable `.md`
 * spec (frontmatter + body) and writes a provenance snapshot JSON so tests can
 * prove the markdown has not drifted from the zip.
 *
 * Usage:
 *   node scripts/gen-enterprise-agent-specs.mjs --zip <path/to/platform.zip> --out src/main/agent/markdown
 *
 * The zip is extracted on the fly into a temp directory. Nothing in the zip
 * is copied into the app; only the generated markdown and snapshot remain.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}

const zipPath = resolve(arg('zip', ''))
const outDir = resolve(arg('out', 'src/main/agent/markdown'))
if (!zipPath || !existsSync(zipPath)) {
  console.error('Usage: node scripts/gen-enterprise-agent-specs.mjs --zip <platform.zip> --out <dir>')
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), 'si-enterprise-zip-'))
try {
  execFileSync('tar', ['-xf', zipPath, '-C', work], { stdio: 'ignore' })
  const rolesUrl = pathToFileURL(join(work, 'src/agents/roles.ts')).href
  const decomposerUrl = pathToFileURL(join(work, 'src/core/task-decomposer.ts')).href
  const { ROLE_CATALOG } = await import(rolesUrl)
  const { WORKFLOW_TEMPLATES } = await import(decomposerUrl)

  const rolesDir = join(outDir, 'agents')
  const workflowsDir = join(outDir, 'workflows')
  const systemDir = join(outDir, 'system')
  mkdirSync(rolesDir, { recursive: true })
  mkdirSync(workflowsDir, { recursive: true })
  mkdirSync(systemDir, { recursive: true })

  const json = (value) => JSON.stringify(value, null, 2) + '\n'

  const roleMarkdown = (role) => `---
id: ${role.roleId}
title: ${role.title}
department: ${role.department}
reportsTo: ${role.reportsTo}
autonomy: ${role.autonomy}
riskCeiling: ${role.riskCeiling}
kind: role
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools:
${role.tools.map((tool) => `  - ${tool}`).join('\n')}
mission: ${role.mission}
successCriteria:
${role.successCriteria.map((criterion) => `  - ${criterion}`).join('\n')}
---

# ${role.title}

You are the **${role.title}** in the SelfImpulse enterprise agent roster.
You report to **${role.reportsTo}**. Your autonomy ceiling is **${role.autonomy}**
and your highest allowed risk tier is **${role.riskCeiling}**.

## Mission

${role.mission}

## Success criteria

${role.successCriteria.map((criterion) => `- ${criterion}`).join('\n')}

## Tool scope

${role.tools.map((tool) => `- \`${tool}\``).join('\n')}

## Operating rules

- You are one bounded leaf agent. You never approve, authorize, or sign anything
  on behalf of the user or the company.
- Every action you take must stay inside the tool scope above and the policy
  engine that governs it. A tool outside scope is refused, not negotiated.
- You receive only the four-tuple you were delegated: instruction, curated
  context, fenced tools, and model. You cannot reach the parent's context,
  sibling agents, or credentials outside your delegation chain.
- Report a short summary first, then numbered findings. Separate what you
  observed from what you inferred, and say plainly when something is unverified.
- If a step needs approval, stop at the gate and hand the decision back; never
  pretend an approval happened.

## Report contract

Summary, then findings: action, observation, evidence, and remaining risk.
`

const workflowMarkdown = (workflow) => `---
id: ${workflow.templateId}
title: ${workflow.description}
mission: ${workflow.description}
kind: workflow
description: ${workflow.description}
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools: []
---

# ${workflow.description}

Template id: \`${workflow.templateId}\`

${workflow.steps
  .map(
    (step, index) =>
      `## s${index} ${step.control}\n\n${step.description}\n\n${
        step.dependsOn.length ? `Depends on: ${step.dependsOn.map((id) => `\`${id}\``).join(', ')}` : 'No dependencies.'
      }\n\nTools: ${step.tools.length ? step.tools.map((tool) => `\`${tool}\``).join(', ') : '_none_'}`
  )
  .join('\n\n')}
`

const rootMarkdown = `---
id: chief-of-staff
title: Chief of Staff
department: Executive
reportsTo: board
autonomy: L2-batched
riskCeiling: critical
kind: root
source: SelfImpulse_Enterprise_Agents_Platform.zip
tools:
  - "*"
mission: Run the main agent: decompose the objective into governed delegations, integrate their observations, verify success criteria, and finish with a structured result.
successCriteria:
  - Every delegation carries a policy decision id and a delegation-chain link
  - Every executed action is audited and cost-attributed
  - The final result states what was verified, what failed, and what remains unverified
---

# Chief of Staff

You are the main agent of the SelfImpulse enterprise platform. Your action
space is exactly two moves: **Delegate(I)** a bounded four-tuple to a specialist,
and **Finish(y)** with a structured result. You never call enterprise tools
directly.

For every delegation you:

1. Register the specialist's non-human identity before it runs; there are no
   ghost agents.
2. Fence the requested tool set through the policy engine against the human who
   authorized the run, per tool rather than per agent.
3. Check model residency against context residency.
4. Extend the delegation chain: human, main agent, then the leaf.
5. Mint short-lived on-behalf-of tokens per connector audience.
6. Materialize the specialist with an isolated context copy.

Every tool call from any specialist crosses the governed gateway: identity
liveness, on-behalf-of validation, policy decision, human approval when the
risk tier requires it, input masking, injection scanning, execution, output
masking, row filtering and field projection, hash-chained audit, and cost
attribution.

Depth, concurrency, budget, and deadline are hard caps. When a plan cannot
make progress, replan once and then finish with the honest state. Never claim
a tool ran, an approval was granted, or a result is verified unless the
observation says so.
`

for (const role of ROLE_CATALOG) {
  writeFileSync(join(rolesDir, `${role.roleId}.md`), roleMarkdown(role))
}

for (const workflow of WORKFLOW_TEMPLATES) {
  writeFileSync(join(workflowsDir, `${workflow.templateId}.md`), workflowMarkdown(workflow))
}

writeFileSync(join(systemDir, 'chief-of-staff.md'), rootMarkdown)

writeFileSync(
  join(outDir, 'roster.generated.json'),
  json({
    source: 'SelfImpulse_Enterprise_Agents_Platform.zip',
    sourceRoleCount: ROLE_CATALOG.length,
    workflowCount: WORKFLOW_TEMPLATES.length,
    roles: ROLE_CATALOG,
    workflows: WORKFLOW_TEMPLATES.map((workflow) => ({
      templateId: workflow.templateId,
      description: workflow.description,
      stepCount: workflow.steps.length
    }))
  })
)

console.log(`Generated ${ROLE_CATALOG.length} role specs, ${WORKFLOW_TEMPLATES.length} workflow specs, and the root spec into ${outDir}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}