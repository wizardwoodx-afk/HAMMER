/* ============================================================================
   Assembler edge geometry.

   A smooth left-to-right cubic Bezier between two port centers: both control
   points stay horizontal (same y as their endpoint) and their reach scales
   with the horizontal distance, clamped so short hops still curve and long
   hops do not overshoot. Pure and deterministic: bad coordinates degrade to
   zero instead of producing NaN in the path.
   ========================================================================= */

const CONTROL_RATIO = 0.5
const CONTROL_MIN = 40
const CONTROL_MAX = 240

/** Control-point reach for a horizontal gap: half the gap, clamped. */
function controlOffset(dx: number): number {
  return Math.min(CONTROL_MAX, Math.max(CONTROL_MIN, Math.abs(dx) * CONTROL_RATIO))
}

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** Round to two decimals and drop negative zero, keeping paths stable. */
function format(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/**
 * SVG path for an edge from one port center to another:
 * `M x y C c1x c1y, c2x c2y, x y` with horizontal, distance-proportional,
 * clamped control points.
 */
export function edgePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const fromX = finite(from?.x)
  const fromY = finite(from?.y)
  const toX = finite(to?.x)
  const toY = finite(to?.y)
  const offset = controlOffset(toX - fromX)
  return `M ${format(fromX)} ${format(fromY)} C ${format(fromX + offset)} ${format(fromY)}, ${format(toX - offset)} ${format(toY)}, ${format(toX)} ${format(toY)}`
}

/** Point halfway between the endpoints, for labels on the edge. */
export function edgeMidpoint(
  from: { x: number; y: number },
  to: { x: number; y: number }
): { x: number; y: number } {
  const fromX = finite(from?.x)
  const fromY = finite(from?.y)
  const toX = finite(to?.x)
  const toY = finite(to?.y)
  const x = Math.round(((fromX + toX) / 2) * 100) / 100
  const y = Math.round(((fromY + toY) / 2) * 100) / 100
  return { x: Object.is(x, -0) ? 0 : x, y: Object.is(y, -0) ? 0 : y }
}
