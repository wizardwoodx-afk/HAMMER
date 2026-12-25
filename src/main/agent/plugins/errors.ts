/** Stable, machine-readable failure codes for the plugin kernel. A caller
 *  branches on `code`; the message is for the person reading the log. */
export type PluginKernelErrorCode =
  | 'invalid-manifest'
  | 'duplicate-plugin'
  | 'missing-dependency'
  | 'dependency-cycle'
  | 'missing-capability'
  | 'duplicate-capability'
  | 'kernel-state'
  | 'unknown-capability'
  | 'hook-authority'
  | 'secured-event'

export class PluginKernelError extends Error {
  constructor(
    readonly code: PluginKernelErrorCode,
    message: string,
    readonly detail?: Readonly<Record<string, unknown>>
  ) {
    super(message)
    this.name = 'PluginKernelError'
  }
}

/** One-line rendering of an unknown thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
