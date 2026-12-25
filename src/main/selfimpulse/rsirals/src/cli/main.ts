/**
 * `rsirals` main entrypoint: command routing, global help, --json pass-through
 * and uniform exit codes. Hand-rolled over core parseArgs (no commander dep).
 */
import { makeIo, printError } from './io.js';
import { toCliError, EXIT_OK, EXIT_USAGE } from './errors.js';
import { cmdRun, RUN_HELP } from './commands/run.js';
import { cmdTrain, TRAIN_HELP } from './commands/train.js';
import { cmdEvolve, EVOLVE_HELP } from './commands/evolve.js';
import { cmdDistill, DISTILL_HELP } from './commands/distill.js';
import { cmdSkills, SKILLS_HELP } from './commands/skills.js';
import { cmdAudit, AUDIT_HELP } from './commands/audit.js';
import { cmdArchive, ARCHIVE_HELP } from './commands/archive.js';
import { cmdDoctor, DOCTOR_HELP } from './commands/doctor.js';
import { cmdDemo, DEMO_HELP } from './commands/demo.js';
import { cmdExplain, EXPLAIN_HELP } from './commands/explain.js';
import { cmdStatus, STATUS_HELP } from './commands/status.js';
import { cmdImprove, IMPROVE_HELP } from './commands/improve.js';
import { cmdDataset, DATASET_HELP } from './commands/dataset.js';

export const VERSION = '0.1.0';

export const MAIN_HELP = `rsirals — Recursive Self-Improving Reinforcement Agentic Learning System (v${VERSION})

Usage: rsirals <command> [options]

Commands:
  run       Execute tasks through the agent loop (single task or queue session).
  train     Run L2 SAGE training epochs over seeded tasks.
  evolve    Evolve the agent's own harness (L4 DGM loop).
  distill   Run L3 trajectory curation + distillation rounds.
  skills    Inspect the L1 skill library (list/search/stats/show).
  audit     Verify/inspect the hash-chained audit log.
  archive   Browse and roll back harness variants (L4).
  doctor    Health and configuration check.
  status    Read-only agent status snapshot + next improvement decision.
  improve   Run recursive improvement cycles (auto or a specific layer).
  explain   Provenance traces for skills, episodes, variants.
  demo      Self-contained offline demo of the full loop.
  dataset   Generate/validate/inspect the agent training dataset.
  help      Show this help (or per-command help with: rsirals help <command>).

Global options:
  --json    Machine-readable output for every command.

Exit codes: 0 ok · 1 runtime/degraded · 2 usage · 3 verification failure.

Details: rsirals help <command>`;

interface CommandSpec {
  run: (argv: string[]) => Promise<number>;
  help: string;
}

const COMMANDS: Record<string, CommandSpec> = {
  run: { run: cmdRun, help: RUN_HELP },
  train: { run: cmdTrain, help: TRAIN_HELP },
  evolve: { run: cmdEvolve, help: EVOLVE_HELP },
  distill: { run: cmdDistill, help: DISTILL_HELP },
  skills: { run: cmdSkills, help: SKILLS_HELP },
  audit: { run: cmdAudit, help: AUDIT_HELP },
  archive: { run: cmdArchive, help: ARCHIVE_HELP },
  doctor: { run: cmdDoctor, help: DOCTOR_HELP },
  status: { run: cmdStatus, help: STATUS_HELP },
  improve: { run: cmdImprove, help: IMPROVE_HELP },
  explain: { run: cmdExplain, help: EXPLAIN_HELP },
  demo: { run: cmdDemo, help: DEMO_HELP },
  dataset: { run: cmdDataset, help: DATASET_HELP },
};

export const COMMAND_NAMES = Object.keys(COMMANDS);

/** Programmatic entry (tests + bin script). Returns the process exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  const json = argv.includes('--json');
  const io = makeIo(json);

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    const topic = command === 'help' ? rest[0] : undefined;
    if (topic) {
      const spec = COMMANDS[topic];
      if (!spec) {
        io.write(MAIN_HELP);
        return EXIT_USAGE;
      }
      io.write(spec.help);
      return EXIT_OK;
    }
    io.write(MAIN_HELP);
    return EXIT_OK;
  }
  if (command === '--version' || command === 'version') {
    io.print({ version: VERSION });
    return EXIT_OK;
  }
  const spec = COMMANDS[command];
  if (!spec) {
    io.write(`unknown command '${command}'\n\n${MAIN_HELP}`);
    return EXIT_USAGE;
  }
  try {
    return await spec.run([...rest]);
  } catch (err) {
    return printError(toCliError(err), json);
  }
}

/** Node bin shim: process.exitCode = await main(process.argv.slice(2)). */
export function cliMain(): void {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
