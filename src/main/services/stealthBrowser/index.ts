/**
 * Unified Stealth Browser Engine
 *
 * Integrates:
 * 1. Hidden search browser Firefox-based anti-detect & fingerprint synthesis.
 * 2. Visual GUI control with normalized 0-1000 coordinate reasoning.
 * 3. Browser Task Controller for hybrid routing (DOM vs. Visual GUI).
 * 4. Always-On Stealth Search Router.
 */

import { stealthEngine, StealthEngine } from './stealthEngine'
import { visualGuiEngine, VisualGuiEngine } from './uitarsEngine'
import { taskController, BrowserTaskController } from './taskController'
import { stealthSearchRouter, StealthSearchRouter } from './stealthSearchRouter'
import type {
  BrowserPageContext,
  ControllerDecision,
  StealthSearchOutcome,
  VisualGuiPoint
} from './types'

export * from './types'
export { stealthEngine, StealthEngine }
export { visualGuiEngine, VisualGuiEngine }
export { taskController, BrowserTaskController }
export { stealthSearchRouter, StealthSearchRouter }

export class StealthBrowserCore {
  public readonly searchEngine = stealthEngine
  public readonly visualGui = visualGuiEngine
  public readonly controller = taskController
  public readonly searchRouter = stealthSearchRouter

  /**
   * Evaluates the active page and decides the optimal execution path (DOM vs Visual GUI).
   */
  public evaluatePath(
    intent: { goal: string; targetHint?: string; actionType?: 'click' | 'type' | 'drag' | 'navigate' | 'extract' },
    context: BrowserPageContext
  ): ControllerDecision {
    return this.controller.decideExecutionPath(intent, context)
  }

  /**
   * Performs an always-on stealth search directly routed through the stealth engine.
   */
  public async search(query: string, limit = 8): Promise<StealthSearchOutcome> {
    return this.searchRouter.search(query, limit)
  }

  /**
   * Prepares human-like mouse curve trajectory for a visual click at a normalized visual GUI point.
   */
  public prepareVisualInteraction(
    currentScreenPos: { x: number; y: number },
    targetPoint: VisualGuiPoint,
    viewport: { width: number; height: number }
  ): { targetScreenPos: { x: number; y: number }; curve: ReturnType<typeof stealthEngine.generateHumanCurve> } {
    const targetScreenPos = this.visualGui.toScreenCoords(targetPoint, viewport)
    const curve = this.searchEngine.generateHumanCurve(
      currentScreenPos.x,
      currentScreenPos.y,
      targetScreenPos.x,
      targetScreenPos.y
    )

    return { targetScreenPos, curve }
  }
}

export const stealthBrowser = new StealthBrowserCore()
