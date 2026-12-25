# Proceeder (main process)

The voice + screen computer-use loop. `../proceeder.ts` is the one wiring
point; this folder holds its ports and implementations:

| Area | Files | Role |
|---|---|---|
| Engine | `engine/` | Streamed see/act loop, safety gate, frame differ/ledger, hash-chained journal, confirmation round-trip. |
| Providers | `providers/` | Planner and decider HTTP implementations, the scripted demo planner, and the Credential Proxy secret resolver. |
| Browser | `browser/` | Gated browser service, headless page reader, keyless search cascade, headed host. |
| Voice | `voice/` | Speech-to-text / text-to-speech providers, OS speech bridge, voice session and barge-in registry. |

## Browser tiers: the embedded pane is the headed path

The headed tier is the application's own in-built browser
(`EmbeddedBrowserHost` over the shared `browserService`), **not** a second
visible `BrowserWindow`:

- `browserService.open(scope, url)` + `show(scope)` navigates the one
  Proceeder scope (`proceeder-headed`) and brings it forward, so the person
  can take the page over for sign-in, checkout, or anything else the agent
  must not do.
- Page reads and acts reuse the same snapshot/act scripts as the headless
  tier, so refs (`e0`, `e1`, …) behave identically in both tiers.
- The scope keeps its own session partition, and the shared browser service
  already applies its egress guard and permission policy.

The renderer `BrowserPane` never embeds a page itself: it calls the bridge
(`browserSearch` / `browserOpen` / `browserAct`) and renders the returned
text snapshot. Interactive opens land in the in-built browser window.

## Confirmation

`engine/confirmRoundTrip.ts` implements the interactive confirmer: an
ask-classified action is pushed to the human surface as one request
(id, kind, secret-free summary, risk, countdown) and the answer comes back
through `ProceederService.answerConfirm`. No answer within the countdown is
a deny; a stop cancels every pending request. When no channel is wired the
service keeps its deny-all default.

## Secrets

`providers/secretResolver.ts` resolves provider keys through the
Credential Proxy: `cred://<ref>` names, env values that are `cred://`
placeholders, and registered bare refs are injected for the `proceeder`
principal; plain env names fall back to the environment. An unresolvable
credential reference is a typed error, never a silent env fallback.

## Voice

`voice/osSpeech.ts` is the real text-to-speech player: the OS speech engine
is driven through a child process (utterance on stdin) and every failure is
typed (`proceeder/voice-unavailable`, `proceeder/voice-failed`, or an
AbortError shape when cancelled). The `os` TTS vendor (`os:default`) uses it.
