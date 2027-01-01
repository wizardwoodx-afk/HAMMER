# @cowork/engine

Work Space's agent core — a pure-TypeScript, single-agent runtime implementing
the Work Space build specification (§3–§7): hybrid planner-executor, typed tool
layer with MCP, context and memory engine, governance and security core,
observability, and the economics governor.

## Architecture

```
src/
  shared/     Cross-module contracts: plan DAG, tools, gateway, run,
              errors, deterministic JSON, async primitives.
  host/       Environment ports: fs/process/crypto/time/net + LLM and
              web transports. The engine imports nothing else.
  events/     Event catalog (~60 typed events), hash-chained EventLedger.
  storage/    Persistence ports + in-memory default (the desktop shell
              binds the durable adapter).
  planner/    F1: fast/deep planner, validator, replanner, prompts.
  executor/   DAG scheduler, step runner, $ref binding, checks, checkpoints.
  context/    F3: stable-prefix assembly, compaction, hygiene.
  memory/     Layered memory + local embeddings + retrieval.
  gateway/    C1: providers, router, retries, fallbacks, budgets.
  tools/      F2: registry, builtins (fs/shell/web/git/explore), MCP client.
  skills/     U2: SKILL.md loader, indexer, capture pipeline.
  governance/ F4: permission gate, policy DSL, redaction, injection guard,
              egress control.
  verifier/   U4: inner/outer/meta loops.
  economics/  U5: budget enforcement, cache accounting, degradation.
  observability/ C3: spans, metrics, trace projections.
  runtime/    Composition root: run orchestrator, resume, replay, fork.
  channels/   Outbound integrations (webhook-based, credential-gated).
```

## Ground rules

1. The engine has exactly one dependency: `zod`.
2. All environment access flows through injected `Host` / transports.
3. All run state is event-sourced into a hash-chained ledger.
4. All world-touching actions pass the governance gate.
5. All serialization is deterministic (`stableStringify`).

See `CONVENTIONS.md` for the full engineering contract.

## Classifier

`src/classifier` (exported as the `classifier` namespace) answers, for any
file: what it is (category / language / mime), what it is for (role),
text or binary, whether it contains sensitive material (secrets, PII,
crypto), and how risky it is — deterministically and pure (only the tree
scan touches the world, through the `HostFs` port).

**Pipeline** (`classifyFile(input)`): extension/special-name/compound-suffix
catalog (600+ mappings) → magic bytes (30+ binary signatures, ZIP container
refinement to docx/xlsx/jar/apk/ODF) → shebang → text/binary heuristics
(NUL / control / UTF-8 validity over the head) → language (catalog, shebang,
content detection) → role inference from path & name (test, fixture, CI,
manifest, generated, entrypoint, secret) → sensitivity (filename rules
always; 30 detectors over text when applicable) → risk score 0–100 and
confidence 0–1 from signal agreement. Every step appends to a human-readable
`signals` evidence trail.

**Sensitivity** (`scanText`, `scanFilename`, `sensitivityLevel`): strict
regexes plus validators that kill false positives — Luhn + IIN brand for
credit cards, mod-97 for IBAN, invalid-combination rejection for SSNs,
placeholder/entropy gates for generic assignments, structural JWT
validation, and the full BIP-39 wordlist for mnemonic seed phrases. All
excerpts are masked (≤ first/last 4 chars); no secret material ever leaves
the module.

**Tree scan** (`classifyTree(host, opts)`): BFS walk over the injected
`HostFs` port with deterministic ordering, ignored-dir set
(`node_modules`, `.git`, `dist`, …), per-file read caps, graceful
unreadable-file handling and AbortSignal support; returns a `TreeReport`
with totals, category/language/sensitivity histograms, severity-sorted
findings and risk-ranked files.

**Agent tools** (`classify.*` family, registered in `createBuiltins`):

- `classify.file({path})` — single-file classification with masked
  sensitivity evidence; the model's pre-flight check before reading
  unknown files.
- `classify.tree({path?, maxEntries?})` — condensed whole-tree report
  (counts complete, lists capped) for repository overviews and
  secret/PII audits.

Both are read-only, low-risk, and path-confined to the workspace root.
