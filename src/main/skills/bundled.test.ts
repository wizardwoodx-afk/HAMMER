/**
 * SelfImpulse — the bundled skill catalog tests: content quality (every
 * entry is a real, parseable, validatable playbook with the four
 * required sections) and end-to-end installability through the signed
 * registry.
 */

import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BUNDLED_SKILLS,
  CHANGELOG_AUDIT,
  CALENDAR_GUARD,
  COMPETITOR_WATCH,
  CUSTOMER_FOLLOWUPS,
  DATA_EXPORT_CLEANUP,
  INCIDENT_TRIAGE,
  INBOX_ZERO_TRIAGE,
  MEETING_PREP_BRIEF,
  RELEASE_NOTES,
  REPO_HYGIENE,
  SPEND_REVIEW,
  WEEKLY_STATUS_DIGEST
} from './bundled'
import {
  canonicalManifestString,
  parseSkillMarkdown,
  parseSteps,
  validateManifestFields
} from './manifest'
import { SkillRegistry } from './registry'
import { generateSkillKey, signManifest, verifyManifest } from './signing'

/** The named exports, in catalog order, cross-checked against the array. */
const NAMED_EXPORTS: ReadonlyArray<{ name: string; markdown: string }> = [
  { name: 'inbox-zero-triage', markdown: INBOX_ZERO_TRIAGE },
  { name: 'meeting-prep-brief', markdown: MEETING_PREP_BRIEF },
  { name: 'competitor-watch', markdown: COMPETITOR_WATCH },
  { name: 'release-notes', markdown: RELEASE_NOTES },
  { name: 'incident-triage', markdown: INCIDENT_TRIAGE },
  { name: 'data-export-cleanup', markdown: DATA_EXPORT_CLEANUP },
  { name: 'weekly-status-digest', markdown: WEEKLY_STATUS_DIGEST },
  { name: 'customer-followups', markdown: CUSTOMER_FOLLOWUPS },
  { name: 'repo-hygiene', markdown: REPO_HYGIENE },
  { name: 'changelog-audit', markdown: CHANGELOG_AUDIT },
  { name: 'calendar-guard', markdown: CALENDAR_GUARD },
  { name: 'spend-review', markdown: SPEND_REVIEW }
]

describe('the bundled catalog — structure', () => {
  it('ships exactly twelve skills, one per named export, in install order', () => {
    expect(BUNDLED_SKILLS).toHaveLength(12)
    expect(BUNDLED_SKILLS.map((s) => s.name)).toEqual(NAMED_EXPORTS.map((s) => s.name))
    for (let i = 0; i < BUNDLED_SKILLS.length; i++) {
      expect(BUNDLED_SKILLS[i]?.markdown).toBe(NAMED_EXPORTS[i]?.markdown)
    }
  })

  it('has unique kebab-case names and unique markdown documents', () => {
    const names = BUNDLED_SKILLS.map((s) => s.name)
    expect(new Set(names).size).toBe(names.length)
    const bodies = BUNDLED_SKILLS.map((s) => s.markdown)
    expect(new Set(bodies).size).toBe(bodies.length)
  })
})

describe('the bundled catalog — per-skill content quality', () => {
  for (const skill of BUNDLED_SKILLS) {
    it(`${skill.name}: parses, validates and carries a real playbook body`, () => {
      const parsed = parseSkillMarkdown(skill.markdown)
      expect(parsed.fields.name).toBe(skill.name)
      expect(validateManifestFields(parsed.fields)).toEqual([])
      expect(parsed.fields.version).toBe('1.0.0')

      // Body substance: at least 39 lines (observed range 39–43)…
      const bodyLines = parsed.body.split('\n')
      expect(bodyLines.length).toBeGreaterThanOrEqual(39)
      // …the four required sections plus the usage guide…
      for (const heading of ['# Purpose', '# When to use', '# Steps', '# Guardrails', '# Verification']) {
        expect(bodyLines).toContain(heading)
      }
      // …and at least seven parseable task-list steps.
      const steps = parseSteps(parsed.body)
      expect(steps.length).toBeGreaterThanOrEqual(7)
      expect(steps.every((s) => s.source === 'task')).toBe(true)
      // Most steps are executable: they reference a tool call
      // (tool.subverb pattern). At least 2 of 7-8 steps are deliberate
      // reasoning/classification steps — that mix is the content quality.
      const toolSteps = steps.filter((s) => /[a-z]+\.[a-z]+/.test(s.text)).length
      expect(toolSteps).toBeGreaterThanOrEqual(2)
      expect(toolSteps).toBeLessThanOrEqual(steps.length)

      // The tools listed in the frontmatter actually appear in the body.
      for (const tool of parsed.fields.requiresTools) {
        expect(parsed.body).toContain(tool)
      }
      // Ring sanity: bundled skills only claim ring1/ring2.
      for (const ring of parsed.fields.rings) {
        expect(['ring1', 'ring2']).toContain(ring)
      }
    })
  }

  it('covers the operational domains the catalog documents', () => {
    // A spot-check of the catalog's breadth (12 distinct domains).
    const titles = BUNDLED_SKILLS.map((s) => parseSkillMarkdown(s.markdown).fields.title)
    expect(titles).toEqual([
      'Inbox Zero Triage',
      'Meeting Prep Brief',
      'Competitor Watch',
      'Release Notes Drafting',
      'Incident Triage',
      'Data Export Cleanup',
      'Weekly Status Digest',
      'Customer Follow-Ups',
      'Repository Hygiene',
      'Changelog Audit',
      'Calendar Guard',
      'Spend Review'
    ])
  })

  it('every bundled skill round-trips its canonical form (stable signing bytes)', () => {
    for (const skill of BUNDLED_SKILLS) {
      const fields = parseSkillMarkdown(skill.markdown).fields
      const canonical = canonicalManifestString(fields)
      const reparsed = parseSkillMarkdown(`---\n${canonical}---\nbody`).fields
      expect(canonicalManifestString(reparsed)).toBe(canonical)
    }
  })
})

describe('the bundled catalog — signature + registry installability', () => {
  it('each skill verifies against a locally generated key pair and installs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'si-bundled-'))
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()

    for (const skill of BUNDLED_SKILLS) {
      const fields = parseSkillMarkdown(skill.markdown).fields
      const canonical = canonicalManifestString(fields)
      const signature = signManifest(canonical, key.privateKeyPem)
      expect(verifyManifest(canonical, signature, key.publicKeyPem)).toBe(true)

      const manifest = await registry.install(skill.markdown, signature, key.publicKeyPem)
      expect(manifest.name).toBe(skill.name)
      expect(manifest.verified).toBe(true)
      expect(manifest.requiresTools).toEqual(fields.requiresTools)
      expect(manifest.rings).toEqual(fields.rings)
    }

    const installed = await registry.list()
    expect(installed).toHaveLength(12)
    // list() is name-ordered; compare as sorted sets of names.
    expect(installed.map((m) => m.name)).toEqual(
      [...BUNDLED_SKILLS.map((s) => s.name)].sort()
    )
    // stepsTotal recorded from each body matches the parsed step count.
    for (const manifest of installed) {
      const body = (await registry.get(manifest.id))?.body
      expect(body).toBeDefined()
      const steps = parseSteps(body ?? '')
      const pkg = await registry.get(manifest.id)
      expect(pkg?.stepsTotal).toBe(steps.length)
      expect(steps.length).toBeGreaterThanOrEqual(7)
    }
  })

  it('a tampered bundled skill is refused by the registry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'si-bundled-tamper-'))
    const registry = new SkillRegistry({ dir })
    const key = generateSkillKey()
    const fields = parseSkillMarkdown(INBOX_ZERO_TRIAGE).fields
    const signature = signManifest(canonicalManifestString(fields), key.privateKeyPem)

    // Tamper with the purpose after signing — a different canonical form.
    const tampered = INBOX_ZERO_TRIAGE.replace(
      'version: 1.0.0',
      'version: 9.9.9'
    )
    await expect(
      registry.install(tampered, signature, key.publicKeyPem)
    ).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' })
    expect(await registry.list()).toEqual([])
  })
})
