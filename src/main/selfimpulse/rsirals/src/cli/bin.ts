/**
 * Node bin shim for the rsirals CLI: `node dist/cli/bin.js <command>`.
 * Delegates to cliMain() so the compiled CLI runs as a real executable
 * (package.json "bin": { "rsirals": "dist/cli/bin.js" }).
 */
import { cliMain } from './main.js';

cliMain();
