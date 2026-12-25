import type { GuiActionRequest, ScreenCoordinate } from './types'
import { defaultInputExecutor } from './winInput'
import type { InputExecutor } from './winInput'

export interface TrajectoryPoint {
  x: number;
  y: number;
  t: number;
}

export interface GuiActionOutcome {
  success: boolean;
  pathPoints?: number;
  details?: string;
  error?: string;
}

/**
 * Executes GUI actions on the real desktop through `winInput`.
 *
 * Cursor movement follows `planTrajectory`; every sampled point is sent in
 * order with a short pause between points. The executor is injectable so tests
 * can observe the calls without touching the machine's mouse or keyboard.
 */
export class GuiActionSpace {
  private currentCursor: ScreenCoordinate = { x: 0, y: 0 };
  private cursorKnown = false;
  private executedActions: GuiActionRequest[] = [];
  private readonly executor: InputExecutor;
  private readonly stepDelayMs: number;

  constructor(executor?: InputExecutor, options: { stepDelayMs?: number } = {}) {
    this.executor = executor ?? defaultInputExecutor();
    this.stepDelayMs = Math.max(0, Math.min(100, Math.round(options.stepDelayMs ?? 8)));
  }

  public getCursorPosition(): ScreenCoordinate {
    return { ...this.currentCursor };
  }

  public planTrajectory(start: ScreenCoordinate, target: ScreenCoordinate, steps: number = 20): TrajectoryPoint[] {
    const points: TrajectoryPoint[] = [];
    const dx = target.x - start.x;
    const dy = target.y - start.y;
    const dist = Math.hypot(dx, dy);

    const curvature = 0.12;
    const normalX = -dy / (dist || 1);
    const normalY = dx / (dist || 1);
    const deflection = dist * curvature;

    const p0 = { x: start.x, y: start.y };
    const p1 = { x: start.x + dx * 0.3 + normalX * deflection, y: start.y + dy * 0.3 + normalY * deflection };
    const p2 = { x: start.x + dx * 0.7 - normalX * deflection * 0.5, y: start.y + dy * 0.7 - normalY * deflection * 0.5 };
    const p3 = { x: target.x, y: target.y };

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const ease = 1 - Math.pow(1 - t, 3);
      const inv = 1 - ease;

      const x = Math.pow(inv, 3) * p0.x + 3 * Math.pow(inv, 2) * ease * p1.x + 3 * inv * Math.pow(ease, 2) * p2.x + Math.pow(ease, 3) * p3.x;
      const y = Math.pow(inv, 3) * p0.y + 3 * Math.pow(inv, 2) * ease * p1.y + 3 * inv * Math.pow(ease, 2) * p2.y + Math.pow(ease, 3) * p3.y;

      points.push({ x: Math.round(x), y: Math.round(y), t });
    }

    return points;
  }

  public async executeGuiAction(req: GuiActionRequest): Promise<GuiActionOutcome> {
    this.executedActions.push(req);

    try {
      await this.syncCursor();

      let pathPoints: number | undefined;

      if (req.coordinates) {
        const trajectory = this.planTrajectory(this.currentCursor, req.coordinates);
        await this.executor.movePath(
          trajectory.map((point) => ({ x: point.x, y: point.y })),
          this.stepDelayMs
        );
        this.currentCursor = { ...req.coordinates };
        this.cursorKnown = true;
        pathPoints = trajectory.length;
      }

      switch (req.action) {
        case 'click':
        case 'double_click':
        case 'right_click': {
          const point = this.currentCursor;
          const count = req.action === 'double_click' ? 2 : 1;
          const button = req.action === 'right_click' ? 'right' : 'left';
          await this.executor.clickAt(point.x, point.y, { count, button });
          return {
            success: true,
            pathPoints,
            details: `Clicked ${button} ${count} time${count === 1 ? '' : 's'} at (${point.x}, ${point.y})`
          };
        }

        case 'drag': {
          if (!req.dragTarget) {
            throw new Error('Drag requires dragTarget coordinates.');
          }
          const dragStart = { ...this.currentCursor };
          const trajectory = this.planTrajectory(dragStart, req.dragTarget);
          await this.executor.dragPath(
            trajectory.map((point) => ({ x: point.x, y: point.y })),
            this.stepDelayMs,
            'left'
          );
          this.currentCursor = { ...req.dragTarget };
          this.cursorKnown = true;
          const dragPoints = trajectory.length;
          return {
            success: true,
            pathPoints: (pathPoints ?? 0) + dragPoints,
            details: `Dragged from (${dragStart.x}, ${dragStart.y}) to (${req.dragTarget.x}, ${req.dragTarget.y})`
          };
        }

        case 'type_text': {
          if (!req.text) throw new Error('type_text requires text.');
          await this.executor.typeText(req.text);
          return {
            success: true,
            pathPoints,
            details: `Typed ${req.text.length} character(s) into the focused window`
          };
        }

        case 'hotkey': {
          if (!req.keys || req.keys.length === 0) throw new Error('hotkey requires at least one key.');
          await this.executor.hotkey(req.keys);
          return {
            success: true,
            pathPoints,
            details: `Pressed ${req.keys.join('+')} in the focused window`
          };
        }

        case 'scroll': {
          const delta = req.scrollDelta;
          if (!delta || (delta.dx === 0 && delta.dy === 0)) {
            throw new Error('scroll requires a non-zero scrollDelta.');
          }
          await this.executor.scroll(delta.dx, delta.dy);
          return {
            success: true,
            pathPoints,
            details: `Scrolled by (${delta.dx}, ${delta.dy}) pixels`
          };
        }

        default:
          throw new Error(`Unsupported GUI action "${String(req.action)}".`);
      }
    } catch (error: unknown) {
      this.cursorKnown = false;
      const message = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        error: message,
        details: `The OS did not execute ${req.action}: ${message}`
      };
    }
  }

  public getHistory(): readonly GuiActionRequest[] {
    return this.executedActions;
  }

  /** Seed the start of the first trajectory from the OS, not from an assumed origin. */
  private async syncCursor(): Promise<void> {
    if (this.cursorKnown) return;
    const point = await this.executor.getCursorPosition();
    this.currentCursor = { x: point.x, y: point.y };
    this.cursorKnown = true;
  }
}
