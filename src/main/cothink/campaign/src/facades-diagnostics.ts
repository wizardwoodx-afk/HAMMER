import { TREE_MODULES, treeDiagnostics } from './tree/registry';
import { DEPS_MODULES, depsDiagnostics } from './deps/registry';
import { JOURNAL_MODULES, journalDiagnostics } from './journal/registry';
import { FORECAST_MODULES, forecastDiagnostics } from './forecast/registry';
import { ROLLUP_MODULES, rollupDiagnostics } from './rollup/registry';
import { RECOVER_MODULES, recoverDiagnostics } from './recover/registry';
import { STAKES_MODULES, stakesDiagnostics } from './stakes/registry';

export { treeDiagnostics, depsDiagnostics, journalDiagnostics, forecastDiagnostics, rollupDiagnostics, recoverDiagnostics, stakesDiagnostics };

export function campaignModuleCatalog(): readonly { family: string; modules: readonly string[] }[] {
  return [
    { family: 'tree', modules: TREE_MODULES },
    { family: 'deps', modules: DEPS_MODULES },
    { family: 'journal', modules: JOURNAL_MODULES },
    { family: 'forecast', modules: FORECAST_MODULES },
    { family: 'rollup', modules: ROLLUP_MODULES },
    { family: 'recover', modules: RECOVER_MODULES },
    { family: 'stakes', modules: STAKES_MODULES },
  ];
}
