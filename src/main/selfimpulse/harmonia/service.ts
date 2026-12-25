/**
 * Harmonia: Executive Decision Card Feed for SelfImpulse.
 *
 * Named from Greek "á¼‰ÏÎ¼Î¿Î½Î¯Î±" (harmony, agreement, concord).
 * An open-tandem asynchronous card feed:
 * Instead of endless chat streaming, background agents finish work, draft code patches,
 * stage media or detect issues, packaging them into actionable Decision Cards.
 * The human executive reviews and decides with one click: Accept, Reject, or Iterate.
 */
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { atomicWriteJson, newId, nowIso, readJsonTolerant, dataFallbackDir } from '../../util'
import type {
  HarmoniaDecisionCard,
  HarmoniaDecisionInput,
  HarmoniaDecisionStatus
} from '@shared/types'

function getHarmoniaFile(): string {
  try {
    return join(getPaths().root, 'harmonia_cards.json')
  } catch {
    return join(dataFallbackDir(), '.harmonia_cards.json')
  }
}

export class HarmoniaService {
  private cards: Map<string, HarmoniaDecisionCard> = new Map()
  private loaded = false

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    const file = getHarmoniaFile()
    const stored = await readJsonTolerant<HarmoniaDecisionCard[]>(file, [])
    /* No seed cards: a decision card is a report of real agent work, and a
       first run with none is an honest empty feed, not a place to stage
       fiction from agents that never ran. */
    for (const card of stored) {
      this.cards.set(card.cardId, card)
    }
    this.loaded = true
  }

  private async persist(): Promise<void> {
    const file = getHarmoniaFile()
    const list = Array.from(this.cards.values())
    await atomicWriteJson(file, list)
  }

  async listCards(status?: HarmoniaDecisionStatus): Promise<HarmoniaDecisionCard[]> {
    await this.ensureLoaded()
    const list = Array.from(this.cards.values()).sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    )
    if (!status) return list
    return list.filter((c) => c.status === status)
  }

  async createCard(input: HarmoniaDecisionInput): Promise<HarmoniaDecisionCard> {
    await this.ensureLoaded()
    const cardId = newId('card')
    const card: HarmoniaDecisionCard = {
      cardId,
      agentId: input.agentId,
      agentName: input.agentName,
      title: input.title.trim(),
      summary: input.summary.trim(),
      kind: input.kind,
      diff: input.diff,
      suggestedAction: input.suggestedAction.trim(),
      status: 'pending',
      timestamp: nowIso(),
      metadata: input.metadata
    }

    this.cards.set(cardId, card)
    await this.persist()
    return card
  }

  async decideCard(input: {
    cardId: string
    decision: 'accept' | 'reject'
    comment?: string
  }): Promise<HarmoniaDecisionCard> {
    await this.ensureLoaded()
    const card = this.cards.get(input.cardId)
    if (!card) {
      throw new Error(`Decision card not found: ${input.cardId}`)
    }

    if (input.decision === 'accept') {
      card.status = 'accepted'
    } else {
      card.status = 'rejected'
    }

    if (input.comment) {
      card.metadata = { ...(card.metadata ?? {}), decisionComment: input.comment }
    }

    await this.persist()
    return card
  }

  async dismissCard(cardId: string): Promise<boolean> {
    await this.ensureLoaded()
    const deleted = this.cards.delete(cardId)
    if (deleted) {
      await this.persist()
    }
    return deleted
  }
}

export const harmoniaService = new HarmoniaService()
