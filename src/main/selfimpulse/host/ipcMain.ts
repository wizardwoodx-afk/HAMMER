/**
 * THE MAIN-PROCESS `ipc` SEAM.
 *
 * The engine's large renderer bridge (`ipc/client.ts`) answered every
 * verb through `window.selfImpulseDesktop`. In SelfImpulse the engine runs in
 * the main process, so the handful of verbs its execution core actually calls
 * are implemented here against `host/engineHost.ts` — and nothing else is invented.
 *
 * Call sites: `src/main/selfimpulse/engine/providers.ts` (the model call),
 * `mission/hostDeps.ts` (seat keys + the model call). Filesystem and process
 * work in `mission/checkRunner.ts` already takes the Node branch when
 * `window` is absent, so it does not route through here.
 */
import {
  hostChat,
  hostFsList,
  hostFsMkdir,
  hostFsRead,
  hostFsRemove,
  hostFsWrite,
  hostSecretDelete,
  hostSecretExists,
  hostSecretGet,
  hostSecretSet,
  hostShellExec,
  type HostChatRequest,
  type HostChatResponse
} from './engineHost'

export const ipc = {
  llmChat: (req: HostChatRequest): Promise<HostChatResponse> => hostChat(req),

  secretExists: async (refs: string[]) => hostSecretExists(refs),
  secretGet: async (ref: string) => {
    const value = hostSecretGet(ref)
    return { ref, present: value !== null, value, redacted: false }
  },
  secretSet: async (ref: string, value: string) => hostSecretSet(ref, value),
  secretDelete: async (ref: string) => hostSecretDelete(ref),

  fsRead: async (path: string) => hostFsRead(path),
  fsList: async (path: string) => hostFsList(path),
  fsWrite: async (path: string, content: string) => hostFsWrite(path, content),
  fsMkdir: async (path: string) => hostFsMkdir(path),
  fsRemove: async (path: string, recursive: boolean) => hostFsRemove(path, recursive),

  shellExec: (program: string, args: string[], cwd?: string, timeoutSecs?: number) =>
    hostShellExec(program, args, cwd, timeoutSecs)
}
