// Digital-twin bridge. A snapshot is captured state for the entities a
// scenario models. Snapshots can be validated, diffed against each other, and
// aligned to a scenario so a forward run starts from the captured values.
// Unknown entities and mismatched attribute types are reported, never silently
// merged into the wrong model slot.

import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { fin, mean, median } from './stats';
import type {
  AttrValue, EntityStateSnapshot, ScenarioDefinition, TwinAttrDiff,
  TwinAttrRank, TwinDiff, TwinDriftRank, TwinEntityDiff,
  TwinEntityState, TwinSnapshot, TwinTypeConflict
} from './types';

type Failure = { readonly code: string; readonly message: string };

export function validateSnapshot(value: unknown): Result<TwinSnapshot, Failure> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return err({ code: 'sim.invalid_request', message: 'snapshot must be an object' });
  }
  const input = value as Record<string, unknown>;
  if (typeof input['name'] !== 'string' || input['name'].trim().length === 0) {
    return err({ code: 'sim.invalid_request', message: 'snapshot requires a non-empty name' });
  }
  if (!Array.isArray(input['entities'])) {
    return err({ code: 'sim.invalid_request', message: 'snapshot requires an entities array' });
  }
  const seen = new Set<string>();
  const entities: TwinEntityState[] = [];
  for (const raw of input['entities']) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return err({ code: 'sim.invalid_request', message: 'every snapshot entity must be an object' });
    }
    const entity = raw as Record<string, unknown>;
    if (typeof entity['id'] !== 'string' || entity['id'].trim().length === 0) {
      return err({ code: 'sim.invalid_request', message: 'every snapshot entity needs a non-empty id' });
    }
    if (seen.has(entity['id'])) {
      return err({ code: 'sim.invalid_request', message: `duplicate snapshot entity "${entity['id']}"` });
    }
    seen.add(entity['id']);
    const attrs: Record<string, AttrValue> = {};
    for (const [name, attrValue] of Object.entries((entity['attrs'] ?? {}) as Record<string, unknown>)) {
      if (typeof attrValue !== 'number' && typeof attrValue !== 'boolean' && typeof attrValue !== 'string') {
        return err({ code: 'sim.invalid_request', message: `entity "${entity['id']}" attr "${name}" must be a primitive value` });
      }
      attrs[name] = attrValue;
    }
    entities.push({ id: entity['id'], attrs });
  }
  const params: Record<string, number> = {};
  for (const [name, paramValue] of Object.entries((input['params'] ?? {}) as Record<string, unknown>)) {
    if (typeof paramValue === 'number' && Number.isFinite(paramValue)) params[name] = paramValue;
  }
  return ok({
    name: input['name'].trim(), entities, params,
    source: input['source'] === 'loader' ? 'loader' : 'manual'
  });
}

export function diffSnapshots(a: TwinSnapshot, b: TwinSnapshot): TwinDiff {
  const aMap = new Map(a.entities.map((entity) => [entity.id, entity.attrs]));
  const bMap = new Map(b.entities.map((entity) => [entity.id, entity.attrs]));
  const ids = [...new Set([...aMap.keys(), ...bMap.keys()])].sort();
  const entities: TwinEntityDiff[] = [];
  let changedAttrs = 0;
  let maxAbsDrift = 0;
  let topEntity = '';

  for (const id of ids) {
    const aAttrs = aMap.get(id);
    const bAttrs = bMap.get(id);
    const attrNames = [...new Set([...Object.keys(aAttrs ?? {}), ...Object.keys(bAttrs ?? {})])].sort();
    const attrs: TwinAttrDiff[] = [];
    let entityMax = 0;
    for (const name of attrNames) {
      const left = aAttrs?.[name] ?? null;
      const right = bAttrs?.[name] ?? null;
      const numeric = typeof left === 'number' && typeof right === 'number';
      const absolute = numeric ? right - left : null;
      const relative = numeric ? Math.abs(right - left) / Math.max(Math.abs(left), 1e-9) : null;
      const changed = left !== right;
      if (changed) changedAttrs++;
      if (absolute !== null && Math.abs(absolute) > entityMax) entityMax = Math.abs(absolute);
      attrs.push({ attr: name, a: left, b: right, absDelta: absolute, relDelta: relative, changed });
    }
    if (entityMax > maxAbsDrift) { maxAbsDrift = entityMax; topEntity = id; }
    entities.push({
      id, onlyInA: aAttrs !== undefined && bAttrs === undefined,
      onlyInB: bAttrs !== undefined && aAttrs === undefined,
      attrs, changed: attrs.some((attr) => attr.changed), maxAbsDrift: fin(entityMax)
    });
  }
  return { entities, changedAttrs, maxAbsDrift: fin(maxAbsDrift), topEntity };
}

export interface TwinDiffAnalyticsShape extends TwinDiff {
  readonly totals: {
    readonly entitiesA: number; readonly entitiesB: number; readonly shared: number;
    readonly onlyInA: number; readonly onlyInB: number; readonly changedEntities: number;
    readonly changedAttrs: number; readonly maxAbsDrift: number;
    readonly meanAbsDrift: number; readonly medianAbsDrift: number;
  };
  readonly topEntities: readonly TwinDriftRank[];
  readonly topAttrs: readonly TwinAttrRank[];
  readonly relBands: {
    readonly within1Pct: number; readonly oneToTenPct: number;
    readonly aboveTenPct: number; readonly nonNumericChanged: number;
  };
  readonly coverage: {
    readonly attrsOnlyInA: number; readonly attrsOnlyInB: number;
    readonly conflictsTotal: number; readonly conflicts: readonly TwinTypeConflict[];
  };
  readonly concentration: { readonly top1Share: number; readonly top3Share: number };
}

export function diffAnalytics(a: TwinSnapshot, b: TwinSnapshot, topK = 5): TwinDiffAnalyticsShape {
  const diff = diffSnapshots(a, b);
  const aMap = new Map(a.entities.map((entity) => [entity.id, entity.attrs]));
  const bMap = new Map(b.entities.map((entity) => [entity.id, entity.attrs]));
  const sharedIds = [...aMap.keys()].filter((id) => bMap.has(id));
  const allDrifts = diff.entities.map((entity) => entity.maxAbsDrift).sort((x, y) => y - x);
  const totalDrift = allDrifts.reduce((acc, value) => acc + value, 0);
  const topEntities: TwinDriftRank[] = [...diff.entities]
    .sort((x, y) => y.maxAbsDrift - x.maxAbsDrift)
    .slice(0, topK)
    .map((entity) => ({
      entity: entity.id, maxAbsDrift: entity.maxAbsDrift,
      changedAttrs: entity.attrs.filter((attr) => attr.changed).length,
      meanRelDrift: (() => {
        const values = entity.attrs.filter((attr) => attr.changed && attr.relDelta !== null).map((attr) => attr.relDelta as number);
        return values.length > 0 ? fin(mean(values)) : null;
      })()
    }));

  const topAttrs: TwinAttrRank[] = [];
  let within1Pct = 0;
  let oneToTenPct = 0;
  let aboveTenPct = 0;
  let nonNumericChanged = 0;
  let attrsOnlyInA = 0;
  let attrsOnlyInB = 0;
  const conflicts: TwinTypeConflict[] = [];

  for (const entity of diff.entities) {
    for (const attr of entity.attrs) {
      if (attr.changed) {
        if (attr.relDelta === null) {
          nonNumericChanged++;
        } else {
          const relative = Math.abs(attr.relDelta);
          if (relative <= 0.01) within1Pct++;
          else if (relative <= 0.1) oneToTenPct++;
          else aboveTenPct++;
          topAttrs.push({
            entity: entity.id, attr: attr.attr, a: attr.a, b: attr.b,
            absDelta: Math.abs(attr.absDelta ?? 0), relDelta: attr.relDelta
          });
        }
        const left = aMap.get(entity.id)?.[attr.attr];
        const right = bMap.get(entity.id)?.[attr.attr];
        if (left !== undefined && right !== undefined && typeof left !== typeof right) {
          conflicts.push({ entity: entity.id, attr: attr.attr, kindA: typeof left, kindB: typeof right });
        }
      }
      if (attr.a !== null && attr.b === null) attrsOnlyInA++;
      if (attr.b !== null && attr.a === null) attrsOnlyInB++;
    }
  }
  topAttrs.sort((x, y) => y.absDelta - x.absDelta);

  return {
    ...diff,
    totals: {
      entitiesA: a.entities.length, entitiesB: b.entities.length, shared: sharedIds.length,
      onlyInA: diff.entities.filter((entity) => entity.onlyInA).length,
      onlyInB: diff.entities.filter((entity) => entity.onlyInB).length,
      changedEntities: diff.entities.filter((entity) => entity.changed).length,
      changedAttrs: diff.changedAttrs, maxAbsDrift: diff.maxAbsDrift,
      meanAbsDrift: fin(mean(allDrifts)), medianAbsDrift: fin(median(allDrifts))
    },
    topEntities, topAttrs: topAttrs.slice(0, topK),
    relBands: { within1Pct, oneToTenPct, aboveTenPct, nonNumericChanged },
    coverage: { attrsOnlyInA, attrsOnlyInB, conflictsTotal: conflicts.length, conflicts },
    concentration: {
      top1Share: totalDrift > 0 ? fin((allDrifts[0] ?? 0) / totalDrift) : 0,
      top3Share: totalDrift > 0 ? fin(allDrifts.slice(0, 3).reduce((acc, value) => acc + value, 0) / totalDrift) : 0
    }
  };
}

export function alignSnapshotToScenario(
  definition: ScenarioDefinition, snapshot: TwinSnapshot
): { readonly state: EntityStateSnapshot; readonly report: import('./types').TwinAlignmentReport } {
  const state: Record<string, Record<string, AttrValue>> = {};
  let matchedEntities = 0;
  let appliedValues = 0;
  let skippedMismatches = 0;
  const snapshotOnlyEntities: string[] = [];

  for (const [entityId, attrs] of snapshot.entities.map((entity) => [entity.id, entity.attrs] as const)) {
    const entity = definition.entities.find((item) => item.id === entityId);
    if (entity === undefined) { snapshotOnlyEntities.push(entityId); continue; }
    matchedEntities++;
    const target: Record<string, AttrValue> = {};
    for (const [name, spec] of Object.entries(entity.attrs ?? {})) {
      const kind: import('./types').AttrKind = spec.kind ?? 'number';
      const value = attrs[name];
      if (value === undefined) continue;
      const matches = kind === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : kind === 'boolean' ? typeof value === 'boolean' : typeof value === 'string';
      if (!matches) { skippedMismatches++; continue; }
      let applied = value;
      if (kind === 'number' && typeof value === 'number') {
        applied = Math.max(spec.min ?? Number.NEGATIVE_INFINITY, Math.min(spec.max ?? Number.POSITIVE_INFINITY, value));
      }
      target[name] = applied;
      appliedValues++;
    }
    state[entityId] = target;
  }

  let defaultedAttrs = 0;
  for (const entity of definition.entities) {
    if (state[entity.id] === undefined) continue;
    for (const name of Object.keys(entity.attrs ?? {})) {
      if (state[entity.id][name] === undefined) defaultedAttrs++;
    }
  }

  return {
    state,
    report: { matchedEntities, snapshotOnlyEntities, defaultedAttrs, appliedValues, skippedMismatches }
  };
}
