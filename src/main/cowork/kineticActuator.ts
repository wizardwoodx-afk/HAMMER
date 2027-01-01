import type { BoundingBox, KineticInputEvent, KineticVector, SpatialCoordinates } from './types'
import { defaultInputExecutor } from '../rook/winInput'
import type { InputExecutor } from '../rook/winInput'
import { computerHandoff, type ComputerHandoff } from '../services/computerHandoff'

export interface DisplayGeometry {
  id: string;
  width: number;
  height: number;
  scaleFactor: number;
  isPrimary: boolean;
}

export class DisplayMatrix {
  private displays: DisplayGeometry[] = [];

  constructor(defaultDisplays?: DisplayGeometry[]) {
    if (defaultDisplays && defaultDisplays.length > 0) {
      this.displays = defaultDisplays;
    } else {
      this.displays = [
        {
          id: 'display_primary',
          width: 1920,
          height: 1080,
          scaleFactor: 1.0,
          isPrimary: true
        }
      ];
    }
  }

  public registerDisplay(geometry: DisplayGeometry): void {
    this.displays = this.displays.filter(d => d.id !== geometry.id);
    this.displays.push(geometry);
  }

  public denormalize(coords: SpatialCoordinates): { x: number; y: number } {
    const targetDisplay = coords.displayId
      ? this.displays.find(d => d.id === coords.displayId) || this.getPrimary()
      : this.getPrimary();

    if (!coords.normalized) {
      return { x: Math.round(coords.x), y: Math.round(coords.y) };
    }

    const realX = Math.round(coords.x * targetDisplay.width);
    const realY = Math.round(coords.y * targetDisplay.height);
    return { x: realX, y: realY };
  }

  public getCenterOfBounds(bounds: BoundingBox): SpatialCoordinates {
    return {
      x: Math.round(bounds.left + bounds.width / 2),
      y: Math.round(bounds.top + bounds.height / 2),
      normalized: false
    };
  }

  public getPrimary(): DisplayGeometry {
    return this.displays.find(d => d.isPrimary) || this.displays[0];
  }
}

export interface TrajectoryPoint {
  x: number;
  y: number;
  timeOffsetMs: number;
}

export interface KineticDispatchResult {
  success: boolean;
  executedPathPoints?: number;
  error?: string;
}

/**
 * Drives the real cursor and keyboard through `winInput`.
 *
 * Normalized coordinates are denormalized through `DisplayMatrix`; the sampled
 * Bezier path is sent point by point. The executor is injectable so tests run
 * without moving the machine's pointer. While a human handoff is active on
 * the actuator's scope, every dispatch is refused before the executor is
 * touched — including hover, which would move the person's pointer.
 */
export class KineticActuator {
  private displayMatrix: DisplayMatrix;
  private currentPosition: { x: number; y: number } = { x: 0, y: 0 };
  private positionKnown = false;
  private actionLog: KineticInputEvent[] = [];
  private readonly executor: InputExecutor;
  private readonly handoff: ComputerHandoff;
  private readonly handoffScope: string;

  constructor(
    displayMatrix?: DisplayMatrix,
    executor?: InputExecutor,
    handoff?: ComputerHandoff,
    handoffScope?: string
  ) {
    this.displayMatrix = displayMatrix || new DisplayMatrix();
    this.executor = executor ?? defaultInputExecutor();
    /* Takeover gate: defaults to the shared handoff instance on the desktop
     * scope, so a person holding the keyboard refuses every dispatch here
     * even if a caller never reaches the kernel check. Inject a dedicated
     * instance/scope in tests or for an isolated surface. */
    this.handoff = handoff ?? computerHandoff;
    this.handoffScope = handoffScope ?? 'desktop';
  }

  public generateTrajectory(vector: KineticVector, steps: number = 24): TrajectoryPoint[] {
    const points: TrajectoryPoint[] = [];
    const p0 = { x: vector.startX, y: vector.startY };
    const p3 = { x: vector.targetX, y: vector.targetY };

    const dx = p3.x - p0.x;
    const dy = p3.y - p0.y;
    const distance = Math.hypot(dx, dy);

    const normalX = -dy / (distance || 1);
    const normalY = dx / (distance || 1);
    const deflection = distance * vector.curvature;

    const p1 = {
      x: p0.x + dx * 0.25 + normalX * deflection * 0.8,
      y: p0.y + dy * 0.25 + normalY * deflection * 0.8
    };

    const p2 = {
      x: p0.x + dx * 0.75 + normalX * deflection * 0.4,
      y: p0.y + dy * 0.75 + normalY * deflection * 0.4
    };

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const easeT = 1 - Math.pow(1 - t, 3);
      const oneMinusT = 1 - easeT;

      const x =
        Math.pow(oneMinusT, 3) * p0.x +
        3 * Math.pow(oneMinusT, 2) * easeT * p1.x +
        3 * oneMinusT * Math.pow(easeT, 2) * p2.x +
        Math.pow(easeT, 3) * p3.x;

      const y =
        Math.pow(oneMinusT, 3) * p0.y +
        3 * Math.pow(oneMinusT, 2) * easeT * p1.y +
        3 * oneMinusT * Math.pow(easeT, 2) * p2.y +
        Math.pow(easeT, 3) * p3.y;

      points.push({
        x: Math.round(x),
        y: Math.round(y),
        timeOffsetMs: Math.round(t * vector.durationMs)
      });
    }

    return points;
  }

  public async dispatchKineticEvent(event: KineticInputEvent): Promise<KineticDispatchResult> {
    const takeover = this.handoff.blockReason(this.handoffScope);
    if (takeover !== null) {
      return { success: false, error: takeover };
    }
    this.actionLog.push(event);

    try {
      await this.syncPosition();

      const movementKinds: KineticInputEvent['kind'][] = [
        'click',
        'double_click',
        'right_click',
        'hover',
        'drag'
      ];
      let executedPathPoints: number | undefined;

      if (movementKinds.includes(event.kind)) {
        if (!event.coordinates) {
          throw new Error(`${event.kind} requires coordinates.`);
        }

        const target = this.displayMatrix.denormalize(event.coordinates);
        const vector: KineticVector =
          event.vector ?? {
            startX: this.currentPosition.x,
            startY: this.currentPosition.y,
            targetX: target.x,
            targetY: target.y,
            curvature: 0.15,
            durationMs: 180,
            easingCurve: 'natural_bezier'
          };

        const path = this.generateTrajectory(vector);
        const points = path.map((point) => ({ x: point.x, y: point.y }));
        const end = points[points.length - 1];
        const stepDelay = Math.max(1, Math.round(vector.durationMs / Math.max(1, path.length - 1)));

        if (event.kind === 'drag') {
          await this.executor.dragPath(points, stepDelay, 'left');
        } else {
          await this.executor.movePath(points, stepDelay);
          if (event.kind === 'click' || event.kind === 'double_click' || event.kind === 'right_click') {
            await this.executor.clickAt(end.x, end.y, {
              count: event.kind === 'double_click' ? 2 : 1,
              button: event.kind === 'right_click' ? 'right' : 'left'
            });
          }
        }

        this.currentPosition = { x: end.x, y: end.y };
        this.positionKnown = true;
        executedPathPoints = path.length;

        return { success: true, executedPathPoints };
      }

      if (event.kind === 'type_text') {
        if (!event.textPayload) throw new Error('type_text requires textPayload.');
        if (event.coordinates) {
          executedPathPoints = await this.moveTo(event.coordinates);
        }
        await this.executor.typeText(event.textPayload);
        return { success: true, executedPathPoints };
      }

      if (event.kind === 'key_combination') {
        if (!event.keys || event.keys.length === 0) {
          throw new Error('key_combination requires at least one key.');
        }
        if (event.coordinates) {
          executedPathPoints = await this.moveTo(event.coordinates);
        }
        await this.executor.hotkey(event.keys);
        return { success: true, executedPathPoints };
      }

      if (event.kind === 'scroll') {
        if (!event.scrollDelta) throw new Error('scroll requires scrollDelta.');
        if (event.coordinates) {
          executedPathPoints = await this.moveTo(event.coordinates);
        }
        await this.executor.scroll(event.scrollDelta.deltaX, event.scrollDelta.deltaY);
        return { success: true, executedPathPoints };
      }

      throw new Error(`Unsupported kinetic event "${String(event.kind)}".`);
    } catch (error: unknown) {
      this.positionKnown = false;
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  public getCurrentCoordinates(): SpatialCoordinates {
    return {
      x: this.currentPosition.x,
      y: this.currentPosition.y,
      normalized: false
    };
  }

  public getDisplayMatrix(): DisplayMatrix {
    return this.displayMatrix;
  }

  /** Move to absolute screen pixels, returning how many path points were sent. */
  private async moveTo(coordinates: SpatialCoordinates): Promise<number> {
    const target = this.displayMatrix.denormalize(coordinates);
    const vector: KineticVector = {
      startX: this.currentPosition.x,
      startY: this.currentPosition.y,
      targetX: target.x,
      targetY: target.y,
      curvature: 0.15,
      durationMs: 180,
      easingCurve: 'natural_bezier'
    };
    const path = this.generateTrajectory(vector);
    const stepDelay = Math.max(1, Math.round(vector.durationMs / Math.max(1, path.length - 1)));
    await this.executor.movePath(
      path.map((point) => ({ x: point.x, y: point.y })),
      stepDelay
    );
    this.currentPosition = target;
    this.positionKnown = true;
    return path.length;
  }

  /** Seed the first trajectory from the OS cursor rather than an assumed origin. */
  private async syncPosition(): Promise<void> {
    if (this.positionKnown) return;
    const point = await this.executor.getCursorPosition();
    this.currentPosition = { x: point.x, y: point.y };
    this.positionKnown = true;
  }
}
