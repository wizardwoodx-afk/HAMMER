import { ipcMain } from 'electron';
import { RSIRALS_IPC } from '../../../shared/rsirals';
import { rsiralsSnapshot } from './rsiralsSnapshot';
import { rsiralsEvolution } from '../rsirals/evolve/evolutionStage';

/**
 * The renderer needs the RSIRALS snapshot (which already carries the eight-way
 * status block and the plain-language "what it learned" panel). The two learned
 * switches were registered here but had no consumer in src/preload or
 * src/renderer; they were removed on 2026-11-05. The engine's own loops (fast
 * loop, diagnosis, induction, claims, charters, meta-evolution, evolution
 * settlement) are driven from the agent tools and the mission runtime, never
 * from a window. The task-event feed — the substrate's eye on measured failures
 * — is attached once, here, at the only place this module is registered.
 */
export function registerRsiralsIpc(): void {
  ipcMain.handle(RSIRALS_IPC.snapshot, () => rsiralsSnapshot());

  try {
    rsiralsEvolution.attachTaskEventFeed();
  } catch {
    // The feed is intake, not the product path: if the emitter is unavailable
    // (a stripped host), the loops keep taking signals from their callers.
  }
}
