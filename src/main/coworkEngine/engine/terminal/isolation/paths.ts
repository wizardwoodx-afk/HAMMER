// terminal/isolation/paths.ts — injected Windows-style path operations.

/**
 * Pure string path helpers with Windows separators. They never consult the
 * host OS, so a descriptor built here is byte-identical on every platform. A
 * host may substitute its own `IsolationPaths` when its paths differ.
 */

import type { IsolationPaths, WindowsIsolationEnv } from './types';

/** Build the default Windows-style path operations. */
export function createWindowsPaths(): IsolationPaths {
  const normalize = (value: string): string => value.replace(/\//g, '\\');

  return {
    join(...segments: readonly string[]): string {
      let result = '';
      for (const raw of segments) {
        const segment = normalize(raw);
        if (segment.length === 0) continue;
        if (result.length === 0) {
          result = segment;
          continue;
        }
        const left = result.replace(/\\+$/, '');
        const right = segment.replace(/^\\+/, '');
        result = `${left}\\${right}`;
      }
      return result;
    },

    basename(path: string): string {
      const trimmed = normalize(path).replace(/\\+$/, '');
      return trimmed.split('\\').pop() ?? '';
    },

    dirname(path: string): string {
      const trimmed = normalize(path).replace(/\\+$/, '');
      const index = trimmed.lastIndexOf('\\');
      if (index < 0) return '';
      const head = trimmed.slice(0, index);
      return head.length === 0 || /^[A-Za-z]:$/.test(head) ? `${head}\\` : head;
    },
  };
}

/** Build a complete environment with default paths and caller-supplied values. */
export function createWindowsEnv(
  overrides: Partial<WindowsIsolationEnv> = {}
): WindowsIsolationEnv {
  const paths = overrides.paths ?? createWindowsPaths();
  return {
    paths,
    clock: overrides.clock ?? (() => 0),
    desktop: overrides.desktop ?? 'C:\\Users\\WDAGUtilityAccount\\Desktop',
    runasPath: overrides.runasPath ?? 'C:\\Windows\\System32\\runas.exe',
    sandboxPaths: overrides.sandboxPaths ?? [
      'C:\\Windows\\System32\\WindowsSandbox.exe',
      'C:\\Windows\\SystemApps\\Microsoft.WindowsSandbox_cw5n1h2txyewy\\WindowsSandbox.exe',
    ],
    taskkillPath: overrides.taskkillPath ?? 'C:\\Windows\\System32\\taskkill.exe',
    availability: overrides.availability ?? { runas: true, windowsSandbox: false },
  };
}
