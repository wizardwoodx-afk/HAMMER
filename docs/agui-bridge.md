# AG-UI bridge

`src/main/agent/agui/` is a first-party, typed bridge between SelfImpulse's
event stream and [AG-UI](https://docs.ag-ui.com), the event protocol an agent
backend speaks to a user-facing client. It is **pure mapping**: no socket, no
server, no port, no Electron call. A transport that would carry its events is a
seam (`transport.ts`) and nothing in this slice implements it, because this
project does not open ports as a side effect of a feature.

The AG-UI wire semantics (run lifecycle, streamed text, tool calls, state
deltas, interrupts for approvals and human takeover) shape the mapping below.

## Files

| File | What it owns |
| --- | --- |
| `types.ts` | The pinned AG-UI vocabulary, the state document, stream bookkeeping, inbound commands |
| `ids.ts` | Stable id derivation (`threadId`, `runId`, message/tool/interrupt ids) |
| `limits.ts` | Every size ceiling |
| `sanitize.ts` | Secret redaction, truncation, JSON byte length, JSON Pointer escaping |
| `project.ts` | `Task`/`Artifact`/`BrowserState`/`SubagentRun`/`ApprovalRequest` → client state, and the state diff |
| `schemas.ts` | zod schemas for every outbound event and inbound command; parse/encode/decode |
| `outbound.ts` | `toAgUiEvents(event, state?)` — the reducer, run lifecycle, ordering |
| `inbound.ts` | `mapAgUiCommand(raw)` → typed preload intents |
| `live.ts` | The in-process live mirror: `sendTaskEvent` / `sendApprovalRequest` in `src/main/emitter.ts` publish through `publishAgUiEvent`, which maps with `toAgUiEvents` and fans out to `subscribeAgUiEvents` subscribers plus a bounded recent buffer. No transport is opened. |
| `transport.ts` | The transport seam and the preload-invoker types (interface only) |

## Outbound: our events → AG-UI envelopes

`toAgUiEvents(input, state?)` returns `{ events, state }`. Pass `state` into the
next call and the stream is a deterministic function of the event sequence:
no clock, no disk, no randomness.

| SelfImpulse | AG-UI |
| --- | --- |
| `task` snapshot | `RUN_STARTED` when running and no run is open; `STATE_SNAPSHOT` the first time this task is seen, otherwise `STATE_DELTA`; `TOOL_CALL_*` for step transitions; `RUN_FINISHED` / `RUN_ERROR` on a terminal status |
| `delta` | `RUN_STARTED` if needed → `TEXT_MESSAGE_START` → `TEXT_MESSAGE_CONTENT` (split at 8 KiB) |
| `thinking` | `RUN_STARTED` if needed → `REASONING_START` → `REASONING_MESSAGE_START` → `REASONING_MESSAGE_CONTENT` (our `thinking` is AG-UI's reasoning family) |
| `status` | `RUN_STARTED` for running; `STATE_DELTA` for the task row when known; `RUN_FINISHED` for done/paused; `RUN_ERROR` for error |
| `artifact` | `RUN_STARTED` if needed → `STATE_DELTA` add/replace `/artifacts/<id>` |
| `browser` | `STATE_DELTA` replace `/browser` (state only: the browser can move without an agent run) |
| `toast` | `CUSTOM` `selfimpulse.toast` (state only; global toasts have no task) |
| `subagent` | `RUN_STARTED` if needed → `STATE_DELTA` add/replace `/subagents/<id>` |
| `ApprovalRequest` | `RUN_STARTED` if needed → `STATE_DELTA` add/replace `/approvals/<id>` → `CUSTOM` `selfimpulse.approval_request` → `RUN_FINISHED` with `outcome: { type: 'interrupt', interrupts: [...] }` |

Approvals follow AG-UI 1.0's interrupt/resume model: the run that raised the
approval ends with an interrupt, the client answers with a `resume` entry, and
the next activity on the task starts a new run generation. A republished
escalation is an update to the same interrupt, not a second run.

## Ids and ordering

Every id is a pure function of an id we already hold, so a replay de-duplicates
and a test can assert the correlation:

- thread `task:<taskId>` — one thread per task;
- run `run:<taskId>` for the first run, `run:<taskId>:<generation>` after each
  resume;
- text message id = the source `messageId`;
- reasoning message id = `reasoning:<messageId>` (never the answer's id);
- tool call id = the step's `callId`, else `tool:<stepId>`;
- tool result message id = `tool-result:<toolCallId>`;
- interrupt id = `approval:<approvalId>`.

Ordering is guaranteed by construction, not by the transport:

1. `RUN_STARTED` precedes every run-scoped event; `RUN_FINISHED`/`RUN_ERROR` is
   terminal until the next `RUN_STARTED`.
2. `*_START` precedes its content and its `*_END` for text, reasoning and tool
   calls.
3. At most one text and one reasoning message are open at a time; opening
   another closes the previous one first.
4. A terminal event closes every open message and tool call before it fires.
5. `STATE_SNAPSHOT` is always legal; `STATE_DELTA` operations apply in order and
   are generated in a fixed key order (task, plan, artifacts, browser,
   subagents, approvals; record keys sorted).

## The state document

`AgUiState` is the non-conversational half of a task: task metadata, plan,
artifact metadata, browser, sub-agent runs and pending approvals. It is a view,
not a copy of `Task`:

- **Never projected:** workspace folder paths, artifact `relPath`s, browser
  `scope`/`screenshotRelPath`, provider settings, model keys, message
  attachments, sub-agent permission folder paths, sub-agent transcripts.
  Browser URLs are kept, but secret-bearing query/fragment parameters are
  masked.
- Tool arguments and results are redacted and bounded; approval `details`, diff
  lines and library-page content are dropped entirely.
- Sub-agent instructions and summaries are truncated; findings are a count.

## Inbound: client commands → existing preload methods

`mapAgUiCommand(raw)` parses first (`schemas.ts`), then returns
`{ ok: true, intents }` or `{ ok: false, error }`. An intent names the exact
preload method, the IPC channel and the arguments; the transport adapter calls
`window.selfimpulse[method](...args)`.

| Command | Preload method | IPC channel |
| --- | --- | --- |
| `SEND_MESSAGE` | `sendMessage` | `task:send` |
| `STEER` | `steerTask` | `task:steer` |
| `RESOLVE_APPROVAL` | `respondApproval` | `approval:respond` |
| `RESOLVE_INTERRUPT` | `respondApproval` | `approval:respond` |
| `CANCEL` | `stopTask` | `task:stop` |
| `RESUME` | `resumeTask` | `task:resume` |
| `RETRY` | `retryTask` | `task:retry` |
| `SET_STATE` | `updateTask` | `task:update` |
| `RUN_INPUT` | up to three, in order: `respondApproval`, `updateTask`, `sendMessage` | as above |

`RUN_INPUT` is the AG-UI-native envelope: `threadId` names the task (`task:` is
stripped, a bare id is accepted), every `resume` entry becomes an approval
answer, supported `state` keys become an `updateTask` patch
(`mode`, `permissionMode`, `providerId`, `model`, `title`), and the newest
`user` message becomes a `sendMessage`. Other RunAgentInput fields (`tools`,
`context`, `forwardedProps`, history) are left to the protocol's extensions.

Refusals are typed and never echo the offending value:

- `agui/malformed-envelope` — not an object, not JSON-serializable, no `type`;
- `agui/unknown-command` — a `type` this bridge does not know;
- `agui/invalid-command` — a known command with a bad body (zod paths only);
- `agui/unsupported-command` — valid but nothing this app can forward;
- `agui/envelope-too-large` / `agui/event-too-large`;
- `agui/unknown-interrupt` — an interrupt id this bridge did not raise.

## Validation and limits

`parseAgUiCommand` size-checks the serialized envelope (64 KiB), then validates
its shape. `encodeAgUiEvent` validates every outbound event (256 KiB cap) before
a transport may send it; `decodeAgUiEvent` is the client-side counterpart.
Limits live in `limits.ts` (8 KiB text deltas, 16 KiB redacted tool arguments,
8 KiB tool results, 2 KiB summaries, 1 KiB sub-agent instructions, 32 approval
options, 200 messages and 64 resume entries per run input).

## What leaves the machine

The bridge itself sends nothing. When a transport is eventually wired, the
data it could carry is exactly the envelopes above: task metadata (title,
status, labels, usage), plan text, artifact metadata without paths, browser
URL/title without screenshots or session scope, sub-agent metadata with counts
and truncated summaries, redacted approval card text, the model's own streamed
answer and reasoning text, tool names with redacted/bounded arguments and
results, and toasts.

It never carries API keys, vault records, provider configuration, attachments,
workspace folder paths, screenshots, full tool output or file contents,
approval diff lines or library-page bodies, or sub-agent transcripts and folder
grants. Redaction is defence in depth, not the containment boundary: the
approval broker, the egress proxy and the vault still own what a tool may do
and what a secret is.

## Adopting it later

**Runtime (main).** Keep one stream state per task and feed the existing
emitter; no new port is needed to adopt the mapper:

```ts
const streams = new Map<string, AgUiStreamState>()
subscribeTaskEvents((event) => {
  const taskId = taskIdOf(event)
  if (!taskId) return
  const before = streams.get(taskId) ?? initialAgUiStreamState()
  const { events, state } = toAgUiEvents(event, before)
  streams.set(taskId, state)
  void transport?.send(events)
})
```

The approval broker's `sendApprovalRequest` feeds the same reducer, and a
reconnect sends `toAgUiSnapshot(streams.get(taskId)!)`. The transport (SSE,
WebSocket or MessagePort) is a separate, explicit decision; it must add
authentication and encryption, which the seam does not.

**Renderer.** A client transport decodes events (`decodeAgUiEvent`), applies
`STATE_SNAPSHOT`/`STATE_DELTA` to a local `AgUiState`, and renders text,
reasoning, tool calls and interrupts. User actions become commands:

```ts
const mapping = mapAgUiCommand(command)
if (!mapping.ok) showError(mapping.error)
else for (const intent of mapping.intents) await invoke(intent)

const invoke = (intent: AgUiIpcIntent) =>
  (window.selfimpulse[intent.method] as (...args: unknown[]) => Promise<unknown>)(...intent.args)
```

After a successful `respondApproval`, run `resolveAgUiApproval(state, approvalId)`
so the answered card leaves the client state; the resumed run's next event
starts a new run generation.

## Related existing code

`src/main/selfimpulse/selfimpulse/engine/agui.ts` is an older, emit-only
AG-UI bus inside the merged engine: an `EventTarget` with typed emit helpers,
its own timestamped run ids, and no validation or inbound path. It and this
module do not share types today. A future slice that adopts the bridge should
make the engine emitter publish through `toAgUiEvents` (or retire it into the
archive) rather than run two vocabularies side by side.

## Known gaps (deliberate)

- No transport, listener or port in this slice.
- The pinned vocabulary has no `SUBAGENT_*`, `ACTIVITY_*`, `MESSAGES_SNAPSHOT`
  or protobuf binding; sub-agents travel as state deltas, and a late joiner gets
  a state snapshot plus text from that point, not conversation history.
- Tool calls are derived from `StepRecord` transitions in task snapshots, not
  from a dedicated tool event. A step that starts and finishes between two
  snapshots is reported when it is first seen; a call cut by an approval run
  boundary ends without a result and gets only the result when it completes.
- Approval resolution is correlated by the `approval:` interrupt prefix; a
  republished escalation intentionally does not open a new run.
