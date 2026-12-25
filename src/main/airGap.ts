import { store } from './store'

/**
 * Air-Gapped Sovereign Mode — the one place the rule is defined.
 *
 * Why this module exists: the check lived inline in
 * `agent/providers/index.ts` and nowhere else, so every turn that went through
 * `backend/provider.ts` — which is the path the task loop actually uses — reached
 * a cloud endpoint with the mode nominally on. An enterprise setting that is
 * advertised but not enforced is worse than one that does not exist.
 *
 * The rule is deliberately narrow: when `governance.airGappedSovereign` is set,
 * the only reachable model endpoints are loopback. Everything else refuses with a
 * message that names the fix, because the user who turned this on is the user who
 * has to configure a local model.
 */

/** Loopback http(s) origins: `127.0.0.1`, `localhost`, `[::1]`, any port. */
const LOOPBACK_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/.*)?$/i

/** True when the app is configured to refuse every non-loopback model call. */
export function isAirGapEnforced(): boolean {
  try {
    return store.getPublicSettings().governance?.airGappedSovereign === true
  } catch {
    /* Fail closed: a settings read that throws must never silently disable
     * an enterprise guard, so the air gap stays enforced. */
    return true
  }
}

/**
 * Throw unless `baseUrl` is a loopback endpoint, when air-gap is enforced.
 *
 * An empty `baseUrl` means "use the provider's built-in default", which is always
 * a cloud endpoint, so it refuses too. Callers pass the provider kind so the
 * message can say what was blocked without leaking a key.
 */
export function assertAirGapAllowed(baseUrl: string | undefined, kind: string | undefined): void {
  if (!isAirGapEnforced()) return
  const url = (baseUrl ?? '').trim()
  if (url && LOOPBACK_ORIGIN.test(url)) return
  throw new Error(
    `Air-Gapped Sovereign Mode is enforced: outbound requests to external model endpoints are blocked by enterprise policy (blocked provider: ${kind ?? 'unknown'}${url ? ` at ${url}` : ', built-in default endpoint'}). Configure a local model (Ollama or vLLM on 127.0.0.1) in Settings → Models.`
  )
}