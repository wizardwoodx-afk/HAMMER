// ============================================================================
// TERMINAL COMMAND ENGINE — echo (write arguments to stdout)
// ----------------------------------------------------------------------------
// -n suppresses the trailing newline in piped output (the terminal viewport
// itself is line-oriented); -e interprets backslash escapes, -E disables
// them (default). $VAR expansion already happened in the tokenizer.
// ============================================================================

import { parseArgs } from '../args';
import type { CommandSpec } from '../types';

function unescape(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '\\' || i + 1 >= text.length) {
      out += ch;
      continue;
    }
    const next = text[i + 1];
    switch (next) {
      case 'n':
        out += '\n';
        i += 1;
        break;
      case 't':
        out += '\t';
        i += 1;
        break;
      case 'r':
        out += '\r';
        i += 1;
        break;
      case '\\':
        out += '\\';
        i += 1;
        break;
      case '0':
        out += '\0';
        i += 1;
        break;
      default:
        out += ch;
        break;
    }
  }
  return out;
}

export const echoSpec: CommandSpec = {
  name: 'echo',
  summary: 'Write arguments to stdout ($VAR already expanded; -e escapes, -n no newline)',
  usage: 'echo [-n] [-e] [-E] [arg ...]',
  async execute(ctx) {
    const parsed = parseArgs(ctx.args, { flags: ['n', 'e', 'E'] });
    for (const e of parsed.errors) ctx.stderr(`echo: ${e}`);
    if (parsed.errors.length > 0) return 1;

    const interpret = parsed.flags.has('e') && !parsed.flags.has('E');
    const text = interpret ? unescape(parsed.positional.join(' ')) : parsed.positional.join(' ');

    if (parsed.flags.has('n')) {
      ctx.omitTrailingNewline = true;
    }
    // Line-oriented viewport: split multi-line payloads (echo -e "a\nb").
    for (const line of text.split('\n')) ctx.stdout(line);
    return 0;
  },
};
