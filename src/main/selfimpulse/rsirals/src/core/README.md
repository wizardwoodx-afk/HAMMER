# RSIRALS Core (`src/core`)

Foundation module. Every other module (`l1`–`l4`, `safety`, `infra`, `agent`,
`cli`) imports only from here for shared types, config, errors, events,
logging and utilities.

## Export groups

### `core/types` — Domain entities + Zod schemas

| File | Exports |
|---|---|
| `brand.ts` | Branded ID types (`SkillId`, `EpisodeId`, `TraceId`, …) + `asId` |
| `skill.ts` | `Skill`, `SkillLibraryEntry` schemas; `makeSkill`, `decayUtility`, `updateUtility` (SAGE arXiv:2512.17102 §3) |
| `tools.ts` | MCP-style `ToolDescriptor`, `ToolCallRequest`, `ToolCallResult`, `ToolCall` |
| `episode.ts` | `Observation`, `Step`, `Episode`, `EpisodeOutcome`; `makeEpisode`, `sumUsage` |
| `trajectory.ts` | `Trajectory`, `CurationVerdict`; `makeTrajectory`, `stepSignatureSimilarity` |
| `reward.ts` | `Reward`, `RewardComponent`, `aggregateReward` (SAGE Eq.1 skill-integrated reward) |
| `policy.ts` | `PolicyVersion`, `RolloutGroup`; `computeAdvantages` (GRPO group-normalized), `makeRolloutGroup` |
| `harness.ts` | `HarnessVariant`, `Mutation`, `MutationKind` (L4 evolution) |
| `patch.ts` | `Patch` (unified-diff file-edit proposal) |
| `audit.ts` | `AuditEvent` (hash-chained), `Approval` (HITL); `makeApproval` |
| `benchmark.ts` | `Benchmark`, `BenchmarkResult`; `wilsonLowerBound`, `summarizeBenchmark` |
| `experience.ts` | `ExperienceRecord`, `ReflectionRecord`, `FailureMode`; `computeSalience` |
| `distillation.ts` | `DistillationJob`; `canTransition`, `transitionJob` |

### `core/config` — Layered configuration

- `schema.ts` — full Zod schema tree: root `RsiralsConfig` with per-layer
  `L1Config`…`L4Config`, plus runtime sections (`models`, `store`, `safety`,
  `telemetry`, `eventBus`, `logging`).
- `flags.ts` — `FeatureFlags` (13 static flags), `parseFlags`.
- `defaults.ts` — `DEFAULT_CONFIG`, `DEFAULT_CONFIG_FILE_TEMPLATE` (shipped defaults JSON).
- `merge.ts` — `envToPatch` (`RSIRALS_L2__GRPO__LEARNING_RATE` style), `cliToPatch`, `mergeLayer` with provenance.
- `loader.ts` — `loadConfig({filePath|fileContents, env, cli, flags})`;
  precedence defaults-file → env → CLI; migration-safe (`schemaVersion`).

### `core/errors` — Error hierarchy + Result

- `RsiralsError` base with `code`, `details`, `retryable`;
  `ConfigError`, `ValidationError`, `StoreError`, `ModelClientError`
  (status-aware retryability), `RewardError`, `SandboxError`,
  `PolicyViolationError`, `AuditError`, `EvolutionError`, `CancelledError`,
  `FeatureDisabledError`; `isRsiralsError`, `toRsiralsError`,
  `chainEventHash`, `signAuditHash`.
- `result.ts` — `Result<T,E>`, `ok`, `err`, `toResult`, `fromThrow`,
  `unwrap`, `unwrapOr`, `mapResult`, `mapErr`, `andThen`.

### `core/eventbus` — Typed event system

- `topics.ts` — `TOPIC_CATALOG` (Zod-validated payloads for every event),
  `topicMatches` (`*` / `**` wildcards), `EventMetaSchema`.
- `bus.ts` — `EventBus`: sync + async delivery, catalog validation,
  subscriber filters, `once`, `waitFor`, backpressure drop, dead-letter
  queue, replay, stats.
- `replay.ts` — `parseReplayFile`, `loadEnvelopes`, `serializeEnvelopes`,
  `filterEnvelopes` (JSONL round-trip).

### `core/logging` — Structured logging

- `logger.ts` — `Logger` (levels, `.child()`, `.withTraceId()`), `LogRecord`, `parseLogLevel`.
- `sinks.ts` — `JsonSink`, `PrettySink`, `MemorySink`, `NullSink`.
- `redact.ts` — PII/secret redaction hook: `DEFAULT_REDACTION_RULES`,
  `redactValue`, `redactString`, `rulesFromSpec`.

### `core/ids` — Identifiers

- `ulid.ts` — monotonic ULID generation, `isUlid`, `ulidTimestamp`.

### `core/utils` — Algorithms

| File | Contents |
|---|---|
| `clock.ts` | `Clock`, `SystemClock`, `FakeClock`, `setClock`/`getClock` |
| `canonical.ts` | RFC-8785-style `canonicalize` (stable hashing) |
| `crypto.ts` | `sha256`, `sha256Short`, `hmacSha256`, `safeEqual`, codecs |
| `uuidv7.ts` | RFC 9562 UUIDv7 `uuidv7`, `isUuidv7` |
| `retry.ts` | `retry` (exp backoff + jitter, abortable), `RetryExhaustedError` |
| `timeout.ts` | `withTimeout`, `runWithTimeout`, `anyOf`, `TimeoutError` |
| `semaphore.ts` | `Semaphore`, `Mutex`, `KeyedMutex` |
| `cache.ts` | `LruTtlCache` (LRU+TTL, single-flight `getOrLoad`) |
| `rateLimit.ts` | `TokenBucket`, `FixedWindowLimiter` |
| `topo.ts` | `topoSort`, `dependencyClosure`, `CycleError` |
| `deepClone.ts` | `deepClone`, `deepMerge`, `deepEqual`, `isPlainObject` |
| `json.ts` | `parseJsonAs`, `parseAs`, `parseJsonl`, `toJsonLine`, `safeStringify` |
| `batch.ts` | `chunk`, `Batcher` (time+size flush), `pooledMap` |
| `diff.ts` | LCS line `diffLines`, `parseDiff`, `renderDiff`, `applyDiff` (fuzzy hunk application) |

## Testing

Specs live in `tests/core/` and run with `vitest` (`*.spec.ts`).

## Additions (task 1 follow-up)

| File | Exports |
|---|---|
| `eventbus/persistence.ts` | `EventLogWriter` (buffered JSONL append), `parseEventLog`, `readEventLog`, `tailEventLog`, `replayEventLog` |
| `store/memory.ts` | `IndexedMemoryStore` — secondary indexes (unique/multi), TTL, snapshot/restore |
| `metrics/registry.ts` | `MetricsRegistry` — counters/gauges/histograms/timers, JSON snapshot + Prometheus exposition |
| `health/health.ts` | `HealthRegistry`, `HealthProbe`, critical-tagged aggregation, `HealthRegistry.simple` |
| `utils/streams.ts` | `merge`, `mapAsync`, `filterAsync`, `drain`, `toAsync`, `findAsync`, `countAsync` |
| `utils/circuitbreaker.ts` | `CircuitBreaker` (closed/open/half-open, injectable clock) |
| `utils/tokenizer.ts` | density-aware token estimation, middle truncation, `chunkByTokens` |
| `utils/stringsim.ts` | Jaro, Jaro-Winkler, bigram cosine, `bestSimilarity`, `suggestClosest` |
| `utils/graph.ts` | cycle detection, reachability, closure, `criticalPath`, Tarjan SCC |
| `utils/twotier.ts` | `TwoTierCache` — LRU+TTL fronting a backing store, single-flight |
| `utils/scheduler.ts` | `IntervalJob` — drift-correcting fixed-interval scheduler |
| `utils/cancellation.ts` | `anySignal`, `childSignal`, `deadlineSignal`, `swallowCancel`, `throwIfAborted`, `isCancelled` |
| `utils/args.ts` | `parseArgs` typed CLI parser + flag coercers (config CLI layer) |
| `utils/merkle.ts` | `MerkleTree` (inclusion proofs), `HashChain` (tamper-evident audit chains) |
| `utils/intervalTree.ts` | `IntervalTree` (stab/overlap/contained), `mergeIntervals`, `coveredLength` |
| `utils/bitset.ts` | `BitSet` — word-backed bitvector with set ops + hex round-trip |
| `utils/trie.ts` | `Trie` — prefix trie with longest-prefix match and pruning |
| `utils/provenance.ts` | content hashes, `buildProvenance`, `verifyProvenance`, `composeProvenance` |
| `ids/index.ts` | barrel for `ulid`/`isUlid` |
