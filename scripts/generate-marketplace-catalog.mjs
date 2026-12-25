#!/usr/bin/env node
/**
 * Regenerates resources/marketplace/agents/catalog.json from the role training
 * packs of the AI-coworkers source tree.
 *
 * The packs are TypeScript modules under `<source>/src/training`, indexed by
 * `<source>/src/training/registry.ts`, with static org facts in
 * `<source>/src/company/roles.ts`. This script loads that graph through jiti
 * (the repo already carries it in the dev toolchain), so the packs' path alias
 * (`@/*` -> `<source>/src/*`) and extensionless imports resolve exactly as the
 * source repo intended, then writes the compact marketplace catalog: metadata,
 * counts, and the judgment-layer summaries an installed agent's instructions
 * are built from - never the full 151k-line corpus.
 *
 * Usage:
 *   node scripts/generate-marketplace-catalog.mjs <path-to-role-packs-source>
 *
 * The output is deterministic for one source tree: packs keep registry order,
 * and every list is copied in its authored order.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJiti } from 'jiti'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const sourceArg = process.argv[2] ?? process.env.SELFIMPULSE_ROLE_PACKS
if (!sourceArg) {
  console.error(
    'usage: node scripts/generate-marketplace-catalog.mjs <path-to-role-packs-source>'
  )
  process.exit(1)
}
const sourceRoot = resolve(sourceArg)
const outputPath = join(repoRoot, 'resources', 'marketplace', 'agents', 'catalog.json')

const jiti = createJiti(import.meta.url, { alias: { '@': join(sourceRoot, 'src') } })
const { createTrainingRegistry } = await jiti.import(join(sourceRoot, 'src/training/registry.ts'))
const { roleMetadata } = await jiti.import(join(sourceRoot, 'src/company/roles.ts'))

/** One line, no runaway summaries: the marketplace card is a card. */
function oneLine(text, max = 320) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`
}

/** The highest-weight rubric checks, in the pack's own order for ties. */
function rubricHighlights(rubric, limit = 5) {
  return rubric.qualityGates
    .map((check, index) => ({ check, index }))
    .sort((a, b) => b.check.weight - a.check.weight || a.index - b.index)
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map(({ check }) => oneLine(check.description))
}

const packs = createTrainingRegistry().allPacks()
const seen = new Set()
const agents = packs.map((pack) => {
  if (seen.has(pack.roleId)) throw new Error(`duplicate role id "${pack.roleId}" in the source registry`)
  seen.add(pack.roleId)
  const meta = roleMetadata(pack.roleId)
  return {
    id: pack.roleId,
    personaName: pack.persona.suggestedName,
    title: pack.roleTitle,
    department: meta.department,
    seniority: meta.tier,
    description: oneLine(meta.oneLineMandate),
    tags: [meta.department, meta.tier],
    counts: {
      playbooks: pack.playbooks.length,
      kpis: pack.kpis.length,
      decisionPolicies: pack.decisionPolicies.length,
      escalationRules: pack.escalationRules.length,
      memorySeeds: pack.memorySeeds.length
    },
    install: {
      charterSummary: oneLine(
        `${pack.charter.mission} Success looks like: ${pack.charter.successDefinition}`,
        600
      ),
      playbookTitles: pack.playbooks.map((playbook) => oneLine(playbook.title)),
      kpiNames: pack.kpis.map((kpi) => oneLine(kpi.name)),
      decisionPolicySummaries: pack.decisionPolicies.map((policy) =>
        oneLine(
          `${policy.domain}: ${policy.situation} Default verdict: ${policy.defaultVerdict.replace(/_/g, ' ')}.`,
          400
        )
      ),
      escalationTriggers: pack.escalationRules.map((rule) =>
        oneLine(`${rule.severity} -> ${rule.escalateTo}: ${rule.trigger}`, 400)
      ),
      rubricHighlights: rubricHighlights(pack.rubric),
      onboardingMilestones: pack.onboardingPlan.milestones.map((milestone) =>
        oneLine(`${milestone.day}: ${milestone.milestone}`, 300)
      )
    }
  }
})

const catalog = {
  version: 1,
  source: {
    corpus: 'ready-made role training packs',
    packs: agents.length
  },
  agents
}

mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
console.log(
  `wrote ${agents.length} marketplace agents to ${outputPath} ` +
    `(${JSON.stringify(agents.map((agent) => agent.counts)).length} bytes of counts)`
)
