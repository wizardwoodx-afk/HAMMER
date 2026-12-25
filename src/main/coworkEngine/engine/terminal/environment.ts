// ============================================================================
// TERMINAL COMMAND ENGINE — per-session environment store
// ----------------------------------------------------------------------------
// In-memory variable table keyed by sessionId (globalThis survives Next.js
// route-module reloads). Seeded with the sandbox identity (USER, SHELL, TERM,
// PATH, PWD); PWD is kept in sync with the session cwd; FOO=bar assignments
// persist for the whole session lifetime. `$?` (last exit code) is composed
// by the executor on top of expandVarInSession.
// ============================================================================

import type { SessionEnvApi, VarExpander } from './types';

export interface SessionEnvState {
  readonly vars: Map<string, string>;
  prevCwd: string | null;
}

const SEED_USER = 'operator';
const SEED_SHELL = '/bin/cowork-sh';
const SEED_TERM = 'xterm-256color';
const SEED_PATH = '/usr/local/bin:/usr/bin:/bin';

const globalStore = globalThis as unknown as {
  __coworkTerminalEnvs?: Map<string, SessionEnvState>;
};

function store(): Map<string, SessionEnvState> {
  if (globalStore.__coworkTerminalEnvs === undefined) {
    globalStore.__coworkTerminalEnvs = new Map();
  }
  return globalStore.__coworkTerminalEnvs;
}

function seed(cwd: string): Map<string, string> {
  return new Map<string, string>([
    ['USER', SEED_USER],
    ['SHELL', SEED_SHELL],
    ['TERM', SEED_TERM],
    ['PATH', SEED_PATH],
    ['PWD', normalizePwd(cwd)],
  ]);
}

function normalizePwd(cwd: string): string {
  return cwd.startsWith('/') ? cwd : `/${cwd}`;
}

/** Creates the env for a session (idempotent; existing tables win). */
export function ensureEnv(sessionId: string, cwd: string): SessionEnvState {
  const existing = store().get(sessionId);
  if (existing !== undefined) return existing;
  const state: SessionEnvState = { vars: seed(cwd), prevCwd: null };
  store().set(sessionId, state);
  return state;
}

/** Drops the env (session deleted). */
export function dropEnv(sessionId: string): void {
  store().delete(sessionId);
}

/** Re-seeds an existing table after a cwd change came from the database. */
export function resyncPwd(sessionId: string, cwd: string): void {
  const state = store().get(sessionId);
  if (state !== undefined) state.vars.set('PWD', normalizePwd(cwd));
}

/** Variable lookup used by $VAR expansion; unset variables yield ''. */
export function expandVarInSession(sessionId: string, name: string): string {
  const state = store().get(sessionId);
  if (state === undefined) return '';
  return state.vars.get(name) ?? '';
}

/** Expands every $NAME / ${NAME} occurrence in a plain string. */
export function expandAllInSession(sessionId: string, text: string): string {
  const expander = makeSessionExpander(sessionId);
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, braced, bare) =>
    expander(typeof braced === 'string' ? braced : bare),
  );
}

/** Builds the tokenizer callback for a session (empty string for unset vars). */
export function makeSessionExpander(sessionId: string): VarExpander {
  return (name: string) => expandVarInSession(sessionId, name);
}

/** Persisted assignment (FOO=bar prefix or bare assignment statement). */
export function setSessionVar(sessionId: string, key: string, value: string): void {
  const state = ensureEnv(sessionId, '/');
  state.vars.set(key, value);
}

/** Sorted [key, value] snapshot for `env` and diagnostics. */
export function envSnapshot(sessionId: string): ReadonlyArray<readonly [string, string]> {
  const state = store().get(sessionId);
  if (state === undefined) return [];
  return Array.from(state.vars.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Records a cwd change: PWD is updated and the old PWD becomes OLDPWD-lite. */
export function setSessionCwd(sessionId: string, cwd: string): void {
  const state = ensureEnv(sessionId, cwd);
  state.prevCwd = state.vars.get('PWD') ?? null;
  state.vars.set('PWD', normalizePwd(cwd));
}

/** Previous working directory for `cd -`; null when never changed. */
export function getPreviousCwd(sessionId: string): string | null {
  const state = store().get(sessionId);
  return state?.prevCwd ?? null;
}

/** Binds the SessionEnvApi handed to every command via ctx.env. */
export function makeSessionEnvApi(sessionId: string): SessionEnvApi {
  return {
    get: (name: string) => {
      const state = store().get(sessionId);
      return state?.vars.get(name);
    },
    set: (name: string, value: string) => {
      setSessionVar(sessionId, name, value);
    },
    snapshot: () => envSnapshot(sessionId),
    previousCwd: () => getPreviousCwd(sessionId),
    setCwd: (cwd: string) => {
      setSessionCwd(sessionId, cwd);
    },
  };
}
