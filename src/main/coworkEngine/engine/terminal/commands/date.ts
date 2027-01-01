// ============================================================================
// TERMINAL COMMAND ENGINE — date (UTC clock with strftime subset)
// ----------------------------------------------------------------------------
// Default coreutils format ('Thu Jun 12 09:41:23 UTC 2025'), -I / --iso-8601
// (date, or full with =seconds), and +FORMAT supporting %Y %y %m %d %H %M
// %S %s %F %T %Z %j. The sandbox clock is always UTC.
// ============================================================================

import { parseArgs } from '../args';
import type { CommandSpec } from '../types';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function dayOfYear(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((d.getTime() - start) / 86_400_000) + 1;
}

function strftime(format: string, now: Date): string {
  let out = '';
  for (let i = 0; i < format.length; i += 1) {
    const ch = format[i];
    if (ch !== '%' || i + 1 >= format.length) {
      out += ch;
      continue;
    }
    const spec = format[i + 1];
    i += 1;
    switch (spec) {
      case 'Y':
        out += String(now.getUTCFullYear()).padStart(4, '0');
        break;
      case 'y':
        out += pad(now.getUTCFullYear() % 100);
        break;
      case 'm':
        out += pad(now.getUTCMonth() + 1);
        break;
      case 'd':
        out += pad(now.getUTCDate());
        break;
      case 'H':
        out += pad(now.getUTCHours());
        break;
      case 'M':
        out += pad(now.getUTCMinutes());
        break;
      case 'S':
        out += pad(now.getUTCSeconds());
        break;
      case 's':
        out += String(Math.floor(now.getTime() / 1000));
        break;
      case 'F':
        out += `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
        break;
      case 'T':
        out += `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`;
        break;
      case 'Z':
        out += 'UTC';
        break;
      case 'j':
        out += pad(dayOfYear(now), 3);
        break;
      case 'n':
        out += '\n';
        break;
      case 't':
        out += '\t';
        break;
      case '%':
        out += '%';
        break;
      default:
        out += `%${spec}`;
        break;
    }
  }
  return out;
}

export const dateSpec: CommandSpec = {
  name: 'date',
  summary: 'Print the UTC date/time (default, -I ISO, +FORMAT strftime subset)',
  usage: 'date [-u] [-I | --iso-8601[=seconds]] [+FORMAT]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, {
      flags: ['u'],
      options: ['I', 'd'],
      alias: { utc: 'u', 'iso-8601': 'I', date: 'd' },
    });
    for (const e of parsed.errors) ctx.stderr(`date: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const now = new Date();
    const formatOperand = parsed.positional.find((p) => p.startsWith('+'));
    if (formatOperand !== undefined) {
      for (const line of strftime(formatOperand.slice(1), now).split('\n')) ctx.stdout(line);
      return 0;
    }
    if (parsed.options.has('I')) {
      const mode = parsed.options.get('I') ?? '';
      if (mode === '' || mode === 'date') {
        ctx.stdout(`${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`);
      } else if (mode === 'seconds' || mode === 'ns') {
        ctx.stdout(
          `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}` +
            `T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}Z`,
        );
      } else {
        ctx.stderr(`date: invalid iso-8601 format '${mode}'`);
        return 1;
      }
      return 0;
    }
    if (parsed.options.has('d')) {
      ctx.stderr('date: -d (arbitrary date parsing) is not supported in the sandbox');
      return 1;
    }
    ctx.stdout(
      `${DAYS[now.getUTCDay()]} ${MONTHS[now.getUTCMonth()]} ${pad(now.getUTCDate())} ` +
        `${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())} UTC ${now.getUTCFullYear()}`,
    );
    return 0;
  },
};
