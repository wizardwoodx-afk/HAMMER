/** The user-model layer: what this app understands about the person, and only
 *  as much as its own rules will let it claim. */
export * from './store'
export * from './recall'
export { AttendantExtraction, attendantExtraction, MODEL_REVIEW_EVERY, type ModelReviewSummary } from './extract'

import { attendantPromptBlock } from './recall'
import { attendantStore } from './store'

/** One call per turn. Says nothing when the profile has nothing it stands on. */
export async function attendantPromptForTurn(nowMs: number = Date.now()): Promise<string> {
  return attendantPromptBlock(await attendantStore.getQuietly(), nowMs)
}
