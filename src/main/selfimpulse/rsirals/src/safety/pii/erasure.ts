/**
 * Right-to-erasure pipeline (GDPR art. 17 / CCPA): locate all records for a
 * subject across registered store adapters, purge (or pseudonymize) them,
 * and produce a signed erasure certificate listing stores touched, records
 * purged, and fields redacted. Locate-then-purge is two-phase so partial
 * failures are resumable and auditable.
 */
import { sha256, hmacSha256 } from '../../core/utils/index.js';
import type { ErasableStore } from '../ports.js';

/** Result of locating a subject across all stores. */
export interface ErasureLocation {
  store: string;
  recordIds: string[];
}

export interface ErasureStoreResult {
  store: string;
  purged: number;
  failed: number;
  fields: string[];
  errors: Array<{ recordId: string; error: string }>;
}

export interface ErasureCertificate {
  /** Subject ids are sensitive; certificates store a hash, never the id. */
  subjectHash: string;
  locations: ErasureLocation[];
  results: ErasureStoreResult[];
  completedAt: number;
  /** HMAC over the certificate body for integrity. */
  signature: string;
}

/**
 * ErasurePipeline — registers store adapters and executes locate/purge.
 * Stores that are not registered are listed in the certificate as absent so
 * coverage gaps are visible rather than silent.
 */
export class ErasurePipeline {
  private readonly stores = new Map<string, ErasableStore>();

  constructor(private readonly signingKey: string) {}

  /** Register an erasable store adapter. */
  register(store: ErasableStore): void {
    if (this.stores.has(store.name)) throw new Error(`store '${store.name}' already registered`);
    this.stores.set(store.name, store);
  }

  /** Registered store names (coverage visibility). */
  registeredStores(): string[] {
    return [...this.stores.keys()];
  }

  /** Phase 1: locate subject records across all registered stores. */
  async locate(subjectId: string): Promise<ErasureLocation[]> {
    const locations: ErasureLocation[] = [];
    for (const store of this.stores.values()) {
      try {
        locations.push({ store: store.name, recordIds: await store.locate(subjectId) });
      } catch (e) {
        locations.push({ store: store.name, recordIds: [] });
        locations.push({ store: `${store.name}#locate-error:${e instanceof Error ? e.message : String(e)}`, recordIds: [] });
      }
    }
    return locations;
  }

  /** Phase 2: purge located records; returns a signed certificate. */
  async erase(subjectId: string, locations?: ErasureLocation[], now = Date.now()): Promise<ErasureCertificate> {
    const found = locations ?? (await this.locate(subjectId));
    const results: ErasureStoreResult[] = [];
    for (const loc of found) {
      if (loc.store.includes('#locate-error')) continue; // diagnostic marker
      const store = this.stores.get(loc.store);
      if (!store) continue;
      let purged = 0;
      let failed = 0;
      const fields = new Set<string>();
      const errors: ErasureStoreResult['errors'] = [];
      for (const recordId of loc.recordIds) {
        try {
          const r = await store.purge(recordId, subjectId);
          if (r.purged) purged++;
          r.fields.forEach((f) => fields.add(f));
        } catch (e) {
          failed++;
          errors.push({ recordId, error: e instanceof Error ? e.message : String(e) });
        }
      }
      results.push({ store: loc.store, purged, failed, fields: [...fields], errors });
    }
    const body = {
      subjectHash: sha256(subjectId),
      // Include diagnostic locate-error markers: erasure certificates must
      // show COVERAGE GAPS (stores that could not be searched), not hide them.
      locations: found,
      results,
      completedAt: now,
      registeredStores: this.registeredStores(),
    };
    return {
      ...body,
      signature: hmacSha256(this.signingKey, JSON.stringify(body)),
    };
  }

  /** Verify a certificate's integrity (export validation). */
  verifyCertificate(cert: ErasureCertificate): boolean {
    const { signature, ...body } = cert;
    return hmacSha256(this.signingKey, JSON.stringify(body)) === signature;
  }
}
