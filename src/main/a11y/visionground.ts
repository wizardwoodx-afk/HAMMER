/**
 * SelfImpulse — the vision-grounding fallback.
 *
 * The accessibility path is always preferred; vision grounding exists for
 * custom-drawn canvas UIs, legacy software and image-heavy pages the
 * accessibility tree cannot describe. When it runs, it is *grounded back
 * into the tree*: candidates that overlap existing elements are
 * deduplicated (IoU ≥ 0.5), dense regions get additional zoom passes,
 * and every candidate keeps its confidence — so the planner can still
 * resolve steps to real refs when the tree has them.
 *
 * The model call itself is an injected port (`VisionPort`); this module
 * owns tiling, merging, dedup, ranking and the report.
 */
import { SelfImpulseError, newId } from '../sovereign-support/contracts'
import type { VisionGrounding } from '@shared/sovereign'
import type { A11yElement } from '@shared/sovereign'
import { nowIso } from '../sovereign-support/fs-utils'

// ---------------------------------------------------------------------------
// Ports and types
// ---------------------------------------------------------------------------

/** One region a vision model proposed. */
export interface VisionCandidate {
  bounds: { x: number; y: number; w: number; h: number }
  label: string
  confidence: number
}

/**
 * The seam to the vision model. `describe` receives an encoded image and
 * returns labeled regions; the caller wires the real provider-backed
 * implementation (the gateway already speaks to vision models).
 */
export interface VisionPort {
  describe(encodedImage: string, hint: string): Promise<VisionCandidate[]>
}

/** Options for a grounding pass. */
export interface VisionGroundOptions {
  /** IoU threshold above which a candidate counts as a tree duplicate. */
  dedupIou?: number
  /** Candidate count that triggers a zoom pass on a region. */
  denseRegionThreshold?: number
  /** Max zoom depth (quadtree splits). */
  maxZoomDepth?: number
  /** Confidence decay per zoom depth. */
  decay?: number
}

export interface VisionGroundResult extends VisionGrounding {
  /** Candidates that survived dedup, ranked. */
  kept: VisionCandidate[]
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Intersection-over-union of two rectangles (both w/h ≥ 0). */
export function iou(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): number {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  if (x2 <= x1 || y2 <= y1) return 0
  const inter = (x2 - x1) * (y2 - y1)
  const union = a.w * a.h + b.w * b.h - inter
  return union <= 0 ? 0 : inter / union
}

/** Center distance of two rectangles normalized by the diagonal of `ref`. */
export function centerDistance(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): number {
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 }
  const diag = Math.hypot(Math.max(a.w, 1), Math.max(a.h, 1))
  return Math.hypot(ac.x - bc.x, ac.y - bc.y) / diag
}

/** Quadtree-split a region into four quadrants. */
export function splitRegion(
  r: { x: number; y: number; w: number; h: number }
): Array<{ x: number; y: number; w: number; h: number }> {
  const hw = r.w / 2
  const hh = r.h / 2
  return [
    { x: r.x, y: r.y, w: hw, h: hh },
    { x: r.x + hw, y: r.y, w: hw, h: hh },
    { x: r.x, y: r.y + hh, w: hw, h: hh },
    { x: r.x + hw, y: r.y + hh, w: hw, h: hh }
  ]
}

// ---------------------------------------------------------------------------
// Grounding
// ---------------------------------------------------------------------------

/** Bounds of the first tree element, or the page viewport when empty. */
function treeFrame(elements: readonly A11yElement[]): { x: number; y: number; w: number; h: number } {
  for (const el of elements) {
    if (el.bounds !== null && el.bounds.w > 0 && el.bounds.h > 0) {
      return { x: el.bounds.x, y: el.bounds.y, w: el.bounds.w, h: el.bounds.h }
    }
  }
  return { x: 0, y: 0, w: 1280, h: 800 }
}

/**
 * Run one vision-grounding pass: full-frame describe, zoom passes on dense
 * regions, IoU dedup against the tree, confidence ranking.
 *
 * `encodedImage` is the full-frame capture; zoom passes crop client-side
 * by describing sub-regions with a hint naming the quadrant — the port
 * contract lets the wired implementation crop or not, but every candidate
 * it returns for a zoom must carry its confidence; decay is applied here.
 */
export async function groundVision(
  port: VisionPort,
  encodedImage: string,
  elements: readonly A11yElement[],
  options: VisionGroundOptions = {}
): Promise<VisionGroundResult> {
  const dedupIou = options.dedupIou ?? 0.5
  const denseThreshold = options.denseRegionThreshold ?? 8
  const maxDepth = options.maxZoomDepth ?? 2
  const decay = options.decay ?? 0.9

  const frame = treeFrame(elements)
  const all: VisionCandidate[] = []
  const first = await port.describe(encodedImage, 'full frame')
  all.push(...first)

  // Zoom passes: regions dense with candidates get re-described deeper.
  let zoomPasses = 0
  let frontier: Array<{ region: { x: number; y: number; w: number; h: number }; depth: number }> = [
    { region: frame, depth: 0 }
  ]
  while (frontier.length > 0) {
    const next: typeof frontier = []
    for (const { region, depth } of frontier) {
      const inRegion = all.filter(
        (c) =>
          c.bounds.x >= region.x - 4 &&
          c.bounds.y >= region.y - 4 &&
          c.bounds.x + c.bounds.w <= region.x + region.w + 4 &&
          c.bounds.y + c.bounds.h <= region.y + region.h + 4
      )
      if (inRegion.length > denseThreshold && depth < maxDepth) {
        for (const quadrant of splitRegion(region)) {
          const sub = await port.describe(encodedImage, `zoom depth ${depth + 1} at ${Math.round(quadrant.x)},${Math.round(quadrant.y)}`)
          zoomPasses += 1
          for (const c of sub) {
            all.push({
              ...c,
              bounds: { ...c.bounds },
              confidence: c.confidence * Math.pow(decay, depth + 1)
            })
          }
          if (sub.length > denseThreshold) next.push({ region: quadrant, depth: depth + 1 })
        }
      }
    }
    frontier = next
  }

  // Dedup against the tree: any candidate IoU-overlapping a tree element
  // is redundant — the tree already describes it with certainty.
  const treeBounds = elements
    .filter((el): el is A11yElement & { bounds: NonNullable<A11yElement['bounds']> } => el.bounds !== null && el.bounds.w > 0)
    .map((el) => el.bounds)
  let dedupedCount = 0
  const treeOnly: VisionCandidate[] = []
  for (const c of all) {
    const dup = treeBounds.some((tb) => iou(c.bounds, tb) >= dedupIou)
    if (dup) dedupedCount += 1
    else treeOnly.push(c)
  }

  // Rank: confidence first, then closeness to the frame center.
  const cx = frame.x + frame.w / 2
  const cy = frame.y + frame.h / 2
  const ranked = [...treeOnly].sort((a, b) => {
    if (Math.abs(b.confidence - a.confidence) > 1e-6) return b.confidence - a.confidence
    const da = Math.hypot(a.bounds.x + a.bounds.w / 2 - cx, a.bounds.y + a.bounds.h / 2 - cy)
    const db = Math.hypot(b.bounds.x + b.bounds.w / 2 - cx, b.bounds.y + b.bounds.h / 2 - cy)
    return da - db
  })

  const kept = ranked.map((c) => ({
    bounds: c.bounds,
    label: c.label,
    confidence: Number(c.confidence.toFixed(4))
  }))
  return {
    id: newId('vis'),
    at: nowIso(),
    candidates: kept,
    dedupedCount,
    zoomPasses,
    kept
  }
}

/** Validate a candidate list the caller hand-built (used by tests + UI). */
export function assertCandidates(candidates: readonly VisionCandidate[]): void {
  for (const c of candidates) {
    if (
      !Number.isFinite(c.bounds.x) ||
      !Number.isFinite(c.bounds.y) ||
      !Number.isFinite(c.bounds.w) ||
      !Number.isFinite(c.bounds.h) ||
      c.bounds.w < 0 ||
      c.bounds.h < 0
    ) {
      throw new SelfImpulseError('INVALID_INPUT', 'vision candidate bounds must be finite, w/h ≥ 0')
    }
    if (typeof c.label !== 'string' || c.label.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'vision candidate label must be a non-empty string')
    }
    if (!(c.confidence >= 0 && c.confidence <= 1)) {
      throw new SelfImpulseError('INVALID_INPUT', 'vision candidate confidence must be within 0..1')
    }
  }
}
