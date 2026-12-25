/** rsirals CLI barrel: main entrypoint + command modules. */
export * from './errors.js';
export * from './io.js';
export * from './bootstrap.js';
export { main, cliMain, MAIN_HELP, VERSION, COMMAND_NAMES } from './main.js';
export { cmdRun, RUN_HELP } from './commands/run.js';
export { cmdTrain, TRAIN_HELP } from './commands/train.js';
export { cmdEvolve, EVOLVE_HELP } from './commands/evolve.js';
export { cmdDistill, DISTILL_HELP } from './commands/distill.js';
export { cmdSkills, SKILLS_HELP } from './commands/skills.js';
export { cmdAudit, AUDIT_HELP } from './commands/audit.js';
export { cmdArchive, ARCHIVE_HELP } from './commands/archive.js';
export { cmdDoctor, DOCTOR_HELP } from './commands/doctor.js';
export { cmdDemo, runDemo, demoModelClient, demoBenchmarkExecutor, demoHarnessDiff, type DemoReport } from './commands/demo.js';
