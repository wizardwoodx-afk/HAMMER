import type { GuiVisualElement } from './types'
import { VisualGroundingEngine, detectPrimaryDisplay } from './visualGrounding'
import { captureScreen as captureDesktop } from '../capture'

export interface ScreenObservation {
  timestamp: number;
  width: number;
  height: number;
  scaleFactor: number;
  /** Real UI elements supplied by the caller. Never guessed here. */
  detectedElements: GuiVisualElement[];
  /** Path of the PNG written to the OS temp tree, when the capture succeeded. */
  screenshotPath?: string;
  /** Why the screenshot could not be taken, when it could not. */
  error?: string;
}

/**
 * Reads the real primary display and captures a real screenshot of the screen
 * the app is on. Resolution is DIP size times the display scale factor, i.e.
 * physical pixels, matching `winInput` coordinates.
 *
 * Nothing is detected here: this module has no vision model, so
 * `detectedElements` is exactly what the caller passed (empty by default).
 */
export class ScreenSensor {
  private grounding: VisualGroundingEngine;

  constructor(grounding?: VisualGroundingEngine) {
    this.grounding = grounding || new VisualGroundingEngine();
  }

  public async captureScreen(elements: GuiVisualElement[] = []): Promise<ScreenObservation> {
    const display = detectPrimaryDisplay();
    this.grounding.setResolution(display.width, display.height, display.scaleFactor);

    const observation: ScreenObservation = {
      timestamp: Date.now(),
      width: display.width,
      height: display.height,
      scaleFactor: display.scaleFactor,
      detectedElements: elements
    };

    try {
      observation.screenshotPath = await captureDesktop(undefined);
      return observation;
    } catch (error: unknown) {
      observation.error = error instanceof Error ? error.message : String(error);
      return observation;
    }
  }

  public getGrounding(): VisualGroundingEngine {
    return this.grounding;
  }
}
