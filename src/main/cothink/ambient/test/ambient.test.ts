import { describe, expect, it } from 'vitest';
import {
  AmbientFabric,
  AMBIENT_EXTRACTORS,
  EXTRACTOR_SURFACES,
  SURFACE_PERMISSIONS,
  dayKeyOf,
  stableHash,
  type AmbientSignal,
  type SurfaceItem,
  type SurfacePermission,
} from '@co-think/ambient';

const DAY = 86_400_000;
const AT = new Date(2026, 0, 15, 12, 0, 0).getTime();
const DAY_KEY = dayKeyOf(AT);
const OTHER_DAY_KEY = dayKeyOf(AT - 2 * DAY);

function item(surface: SurfaceItem['surface'] = 'email', overrides: Partial<SurfaceItem> = {}): SurfaceItem {
  return {
    id: 'i1',
    surface,
    at: AT,
    title: 'Draft the report',
    body: '',
    participants: ['user'],
    ...overrides,
  };
}

function grant(surface: SurfaceItem['surface'], sinceDay = '1970-01-01'): SurfacePermission {
  return { surface, granted: true, sinceDay, note: '' };
}

function signal(kind: string, statement: string): AmbientSignal {
  return { kind, statement, confidence: 0.9, sourceSurface: 'email' };
}

describe('permission gates', () => {
  it('refuses a surface with no permission entry or a revoked grant', () => {
    const fabric = new AmbientFabric();
    expect(fabric.allows(item('email'))).toBe(false);
    expect(fabric.ingest(item('email'))).toBeNull();

    const revoked = new AmbientFabric({
      permissions: [{ surface: 'email', granted: false, sinceDay: '1970-01-01', note: 'off' }],
    });
    expect(revoked.ingest(item('email'))).toBeNull();
    expect(revoked.diagnostics().events).toBe(0);
  });

  it('keeps items older than the surface sinceDay off-limits', () => {
    const fabric = new AmbientFabric({ permissions: [grant('email', DAY_KEY)] });
    expect(fabric.ingest(item('email', { at: AT - 2 * DAY }))).toBeNull();
    expect(fabric.ingest(item('email', { at: AT }))).not.toBeNull();
    expect(fabric.diagnostics().events).toBe(1);
  });

  it('marks calendar granted by default while email and messaging wait', () => {
    const bySurface = new Map(SURFACE_PERMISSIONS.map((p) => [p.surface, p.granted]));
    expect(bySurface.get('calendar')).toBe(true);
    expect(bySurface.get('email')).toBe(false);
    expect(bySurface.get('messaging')).toBe(false);
  });
});

describe('extraction', () => {
  it('produces every declared signal kind from its own surfaces', () => {
    const primaryKind: Record<string, string> = {
      commitments: 'commitment',
      deadlines: 'deadline',
      decisions: 'decision',
      'open-loops': 'open-loop',
      'project-states': 'project-state',
      facts: 'fact',
      risks: 'risk',
      measurements: 'measurement',
    };
    for (const [key, extract] of Object.entries(AMBIENT_EXTRACTORS)) {
      if (key === 'generic') continue;
      const surfaces = EXTRACTOR_SURFACES[key];
      expect(surfaces.length).toBeGreaterThan(0);
      const source = item(surfaces[0] as SurfaceItem['surface'], {
        body: 'I will close this by Friday',
      });
      const kinds = extract(source).map((s) => s.kind);
      expect(kinds, key).toContain(primaryKind[key]);
    }
  });

  it('keeps preference and measurement signals with their confidences', () => {
    const source = item('email', {
      title: 'Draft the report',
      body: 'I prefer to run 21 km by Friday',
    });
    const signals = AMBIENT_EXTRACTORS.commitments(source);
    const byKind = new Map(signals.map((s) => [s.kind, s]));
    expect(byKind.get('commitment')?.confidence).toBe(0.8);
    expect(byKind.get('preference')?.confidence).toBe(0.7);
    expect(byKind.get('measurement')?.confidence).toBe(0.75);
    expect(byKind.get('measurement')?.statement).toContain('21 km');
  });

  it('does not extract from a surface the extractor does not read', () => {
    const source = item('calendar', { body: 'I will close this by Friday' });
    expect(AMBIENT_EXTRACTORS.commitments(source)).toEqual([]);
    expect(AMBIENT_EXTRACTORS.deadlines(source).map((s) => s.kind)).toContain('deadline');
  });
});

describe('deduplication', () => {
  it('reduces a repeated statement to reducedTo on the later event', () => {
    const fabric = new AmbientFabric({
      permissions: [grant('email')],
      extractors: { generic: () => [signal('commitment', 'Done by Friday')] },
    });
    const first = fabric.ingest(item('email', { id: 'a' }))!;
    const second = fabric.ingest(item('email', { id: 'b' }))!;

    expect(first.signals).toHaveLength(1);
    expect(second.signals).toHaveLength(0);
    expect(second.reducedTo).toEqual(['Done by Friday']);
    expect(fabric.diagnostics().deduped).toBe(1);
  });

  it('fingerprints the kind as well as the statement', () => {
    let call = 0;
    const fabric = new AmbientFabric({
      permissions: [grant('email')],
      extractors: {
        generic: () => {
          call++;
          return call === 1
            ? [signal('commitment', 'X')]
            : [signal('commitment', 'X'), signal('decision', 'X')];
        },
      },
    });
    fabric.ingest(item('email', { id: 'a' }));
    const second = fabric.ingest(item('email', { id: 'b' }))!;
    expect(second.signals.map((s) => s.kind)).toEqual(['decision']);
    expect(second.reducedTo).toEqual(['X']);
  });

  it('builds deterministic ids from surface, item id, and time', () => {
    const options = {
      permissions: [grant('email')],
      extractors: {},
    };
    const a = new AmbientFabric(options).ingest(item('email', { id: 'i1' }))!;
    const b = new AmbientFabric(options).ingest(item('email', { id: 'i1' }))!;
    expect(a.id).toBe(b.id);
    expect(a.id).toBe(`ing_${stableHash(`email|i1|${AT}`)}`);
  });
});

describe('extractor selection and day lifecycle', () => {
  it('runs surface-prefixed extractors only for their surface, plus generic', () => {
    const fabric = new AmbientFabric({
      permissions: [grant('email'), grant('calendar')],
      extractors: {
        'email-check': () => [signal('from-email', 'email')],
        'calendar-check': () => [signal('from-calendar', 'calendar')],
        generic: (source) => [signal('from-generic', source.surface)],
      },
    });
    const email = fabric.ingest(item('email'))!;
    const calendar = fabric.ingest(item('calendar'))!;
    expect(email.signals.map((s) => s.kind)).toEqual(['from-email', 'from-generic']);
    expect(calendar.signals.map((s) => s.kind)).toEqual(['from-calendar', 'from-generic']);
  });

  it('reports signal and dedup counts for one day only', () => {
    const fabric = new AmbientFabric({
      permissions: [grant('email')],
      extractors: { generic: () => [signal('fact', 'kept')] },
    });
    fabric.ingest(item('email', { id: 'a', at: AT }));
    fabric.ingest(item('email', { id: 'b', at: AT - 2 * DAY }));
    const bundle = fabric.bundleFor(DAY_KEY);
    expect(bundle.events).toHaveLength(1);
    expect(bundle.signalCount).toBe(1);
    expect(bundle.deduped).toBe(0);
    expect(fabric.bundleFor(OTHER_DAY_KEY).events).toHaveLength(1);
  });

  it('deletes a day in one call without touching another day', () => {
    const fabric = new AmbientFabric({
      permissions: [grant('email')],
      extractors: { generic: () => [signal('fact', 'kept')] },
    });
    fabric.ingest(item('email', { id: 'a', at: AT }));
    fabric.ingest(item('email', { id: 'b', at: AT - 2 * DAY }));

    const removed = fabric.deleteDay(DAY_KEY);
    expect(removed).toHaveLength(1);
    expect(fabric.bundleFor(DAY_KEY).events).toHaveLength(0);
    expect(fabric.bundleFor(OTHER_DAY_KEY).events).toHaveLength(1);
    const diagnostics = fabric.diagnostics();
    expect(diagnostics.events).toBe(1);
    expect(diagnostics.days).toBe(1);
    expect(diagnostics.perSurface).toEqual({ email: 1 });
  });
});

describe('event bounds', () => {
  it('keeps the retained events bounded across many ingests', () => {
    const fabric = new AmbientFabric({
      permissions: [grant('email')],
      extractors: { generic: () => [signal('fact', 'kept')] },
    });
    for (let i = 0; i < 1200; i++) fabric.ingest(item('email', { id: `i${i}` }));
    expect(fabric.diagnostics().events).toBe(500);
  });
});
