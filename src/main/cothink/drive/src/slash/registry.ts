/**
 * -----------------------------------------------------
 *
 * The four slash commands with a by-name lookup, plus the input parser and
 * the help lines, re-exported so the family has one front door.
 *
 */


import { goalCommand } from './goal-command';
import { stopCommand } from './stop-command';
import { statusCommand } from './status-command';
import { criteriaCommand } from './criteria-command';
import type { DriveSlashCommand } from '../types';

/** Every slash command the drive family carries, in table order. */
export const DRIVE_SLASH_COMMANDS: readonly DriveSlashCommand[] = [
  goalCommand,
  stopCommand,
  statusCommand,
  criteriaCommand,
];

/** Command count, derived so the array stays the single truth. */
export const DRIVE_SLASH_COUNT: number = DRIVE_SLASH_COMMANDS.length;

/**
 * One slash command by full form ('/goal stop'), bare word ('stop'), or
 * alias ('/g'). Bare words get a slash prepended before matching. Pure.
 */
export function commandByName(name: string): DriveSlashCommand | undefined {
  const trimmed = name.trim();
  const slashed = trimmed.startsWith('/') ? trimmed : '/' + trimmed;
  return DRIVE_SLASH_COMMANDS.find((command) => {
    return command.command === slashed || command.aliases.includes(trimmed) || command.aliases.includes(slashed);
  });
}

/** One line per command: form, aliases, mode, whether it opens a session. Pure. */
export function slashCommandLines(): readonly string[] {
  return DRIVE_SLASH_COMMANDS.map((command) => {
    return (
      command.command +
      ' — ' + command.summary +
      '; aliases: ' + (command.aliases.length > 0 ? command.aliases.join(', ') : 'none') +
      '; mode ' + command.mode +
      ', opens session ' + (command.opensSession ? 'yes' : 'no') +
      '.'
    );
  });
}

export { parseSlashInput, SLASH_HELP_LINES } from './slash-parse';
