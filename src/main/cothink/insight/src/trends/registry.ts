import { activityTrendDiagnostics } from './activity-trend';
import { habitTrendDiagnostics } from './habit-trend';
import { energyTrendDiagnostics } from './energy-trend';
import { focusTrendDiagnostics } from './focus-trend';
import { commitmentTrendDiagnostics } from './commitment-trend';
import { learningTrendDiagnostics } from './learning-trend';
import { spendTrendDiagnostics } from './spend-trend';
import { sleepTrendDiagnostics } from './sleep-trend';
import { toolloadTrendDiagnostics } from './toolload-trend';
import { briefTrendDiagnostics } from './brief-trend';

/** Module catalog: the ids this family ships, in registration order. */
export const DISTILLERY_TRENDS_MODULES: readonly string[] = [
  "activity-trend",
  "habit-trend",
  "energy-trend",
  "focus-trend",
  "commitment-trend",
  "learning-trend",
  "spend-trend",
  "sleep-trend",
  "toolload-trend",
  "brief-trend",
];

/** Diagnostics for every module. */
export function distilleryTrendsDiagnostics() {
  return [
    activityTrendDiagnostics(),
    habitTrendDiagnostics(),
    energyTrendDiagnostics(),
    focusTrendDiagnostics(),
    commitmentTrendDiagnostics(),
    learningTrendDiagnostics(),
    spendTrendDiagnostics(),
    sleepTrendDiagnostics(),
    toolloadTrendDiagnostics(),
    briefTrendDiagnostics(),
  ];
}
