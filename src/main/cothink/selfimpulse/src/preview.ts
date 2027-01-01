/**
 * Handoff previews: a human-readable rendering of what SelfImpulse will open
 * for a capsule, plus a plain-text form suitable for a notification body or a
 * clipboard. Nothing here opens a window; it only describes the destination.
 */

import type { HandoffCapsule } from '@co-think/contracts'
import { mappingFor } from './positions.js'
import { deepLinkForCapsule, type V5DeepLink } from './route.js'

export interface CapsulePreview {
  readonly capsuleId: string
  readonly title: string
  readonly surface: string
  readonly mode: string
  readonly deepLink: V5DeepLink
  readonly focus: string
  readonly openQuestions: readonly string[]
  readonly artifactCount: number
  readonly summaryLines: readonly string[]
  /** A short one-line summary for list rows. */
  readonly headline: string
  /** The full plain-text rendering. */
  readonly asText: string
}

/** Split a summary into trimmed, non-empty lines (capped for display). */
function summaryLines(summary: string, max = 8): readonly string[] {
  return summary
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, max)
}

export function previewCapsule(capsule: HandoffCapsule): CapsulePreview {
  const link = deepLinkForCapsule(capsule)
  const mapping = mappingFor(capsule.surface)
  const lines = summaryLines(capsule.summary)
  const headline =
    capsule.openQuestions.length > 0
      ? `${capsule.title} — ${capsule.openQuestions.length} open question${
          capsule.openQuestions.length === 1 ? '' : 's'
        }`
      : capsule.title
  const text = [
    headline,
    `Open in: ${link.label} (${link.note})`,
    '',
    ...lines,
    ...(capsule.openQuestions.length > 0
      ? ['', 'Open questions:', ...capsule.openQuestions.map((question) => `- ${question}`)]
      : []),
    ...(capsule.artifactIds.length > 0
      ? ['', `${capsule.artifactIds.length} artifact(s) attached`]
      : []),
    '',
    `Capsule ${capsule.id} · ${capsule.createdAt}`
  ].join('\n')
  return {
    capsuleId: capsule.id,
    title: capsule.title,
    surface: capsule.surface,
    mode: capsule.selfimpulseMode,
    deepLink: link,
    focus: mapping.focus,
    openQuestions: capsule.openQuestions,
    artifactCount: capsule.artifactIds.length,
    summaryLines: lines,
    headline,
    asText: text
  }
}

/** Convenience: just the plain-text rendering. */
export function formatCapsuleAsText(capsule: HandoffCapsule): string {
  return previewCapsule(capsule).asText
}

/** Preview a list of capsules, newest first as given. */
export function previewAll(capsules: readonly HandoffCapsule[]): readonly CapsulePreview[] {
  return capsules.map(previewCapsule)
}