/**
 * A small, representative set of energy strategies.
 *
 * Each strategy is a pure function from a task list and an energy snapshot to
 * a new task list. They are applied in order by the engine and never mutate
 * their inputs.
 */

import {
  clamp,
  round,
  EnergyCognitiveLoad,
  type EnergySnapshot,
  type EnergyTask,
} from "./types.js";
import type { EnergyStrategy } from "./energy-engine.js";

/** Step a heavy task down when the available budget is tight. */
export const conservativeDownshiftStrategy: EnergyStrategy = (tasks, snapshot) => {
  if (snapshot.availableSpoons >= 8) return tasks;
  const hasHeavy = tasks.some(
    (task) => task.state !== "done" && task.load === EnergyCognitiveLoad.Heavy,
  );
  if (!hasHeavy) return tasks;
  return tasks.map((task) => {
    if (task.load !== EnergyCognitiveLoad.Heavy || task.state === "done") return task;
    return {
      ...task,
      load: EnergyCognitiveLoad.Medium,
      spoonCost: round(Math.max(0.5, task.spoonCost - 1), 2),
      tags: [...task.tags, "downshifted-for-energy"],
    };
  });
};

/** Keep deep work first in the ordering so it can claim the next peak window. */
export const peakFirstOrderingStrategy: EnergyStrategy = (tasks) => {
  const rank = (task: EnergyTask): number => {
    switch (task.load) {
      case EnergyCognitiveLoad.Heavy:
        return 0;
      case EnergyCognitiveLoad.Medium:
        return 1;
      case EnergyCognitiveLoad.Light:
        return 2;
      default:
        return 3;
    }
  };
  return [...tasks].sort(
    (a, b) => rank(a) - rank(b) || a.priority - b.priority || a.title.localeCompare(b.title),
  );
};

/** Clamp every actionable task into a legal, achievable spoon range. */
export const spoonFloorStrategy: EnergyStrategy = (tasks) =>
  tasks.map((task) => {
    if (task.state === "done" || task.state === "dropped") return task;
    const spoonCost = round(clamp(task.spoonCost, 0.5, 3), 2);
    return spoonCost === task.spoonCost ? task : { ...task, spoonCost };
  });

export const DEFAULT_ENERGY_STRATEGIES: readonly EnergyStrategy[] = [
  conservativeDownshiftStrategy,
  peakFirstOrderingStrategy,
  spoonFloorStrategy,
];

/** Describe a snapshot's energy band in one short line. */
export function describeEnergyBand(snapshot: EnergySnapshot): string {
  if (snapshot.availableSpoons <= 5) return "low";
  if (snapshot.availableSpoons < 9) return "moderate";
  return "high";
}
