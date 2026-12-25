import { memoryWriterDiagnostics } from './memory-writer';
import { pursuitLinkerDiagnostics } from './pursuit-linker';
import { radarFeederDiagnostics } from './radar-feeder';
import { narrativeNoterDiagnostics } from './narrative-noter';
import { digestDonorDiagnostics } from './digest-donor';
import { teachExporterDiagnostics } from './teach-exporter';
import { portabilityPackDiagnostics } from './portability-pack';
import { integrationLedgerDiagnostics } from './integration-ledger';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_INTEGRATE_MODULES: readonly string[] = [
  "memory-writer",
  "pursuit-linker",
  "radar-feeder",
  "narrative-noter",
  "digest-donor",
  "teach-exporter",
  "portability-pack",
  "integration-ledger",
];

/** Diagnostics for every module. */
export function scoutIntegrateDiagnostics() {
  return [
    memoryWriterDiagnostics(),
    pursuitLinkerDiagnostics(),
    radarFeederDiagnostics(),
    narrativeNoterDiagnostics(),
    digestDonorDiagnostics(),
    teachExporterDiagnostics(),
    portabilityPackDiagnostics(),
    integrationLedgerDiagnostics(),
  ];
}
