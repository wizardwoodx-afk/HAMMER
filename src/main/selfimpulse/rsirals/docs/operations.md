# Operations runbook

## Quickstart (local, offline)

```bash
pip install -e ".[dev]"
rsirals run "compute 12*35 using the calculator tool" --json
```

The default configuration uses the `local` policy backend: fully
deterministic, no network, trainable in-process. This is the mode the test
suite (2,900+ tests) exercises end-to-end.

## CLI

| Command | Purpose |
|---|---|
| `rsirals run "<task>"` | one-shot task execution, prints episode summary |
| `rsirals train --cycles 2` | SAGE RL cycles (canary-gated) |
| `rsirals distill "<objective>"` | L3 team execution + distillation |
| `rsirals evolve` | L4 harness evolution (blocks on HITL approval) |
| `rsirals status` | subsystem health, skills, memory, cost |
| `rsirals skills` | list skills with stats + validated/experimental |
| `rsirals audit` | verify the audit chain, tail events |
| `rsirals tick` | one proactive scheduler tick |
| `rsirals serve --host 0.0.0.0 --port 8080` | REST API server |
| `rsirals config show / validate` | configuration inspection |

## REST API (built by `rsirals serve`)

| Route | Method | Purpose |
|---|---|---|
| `/v1/health` | GET | liveness |
| `/v1/tasks` | POST | run a task -> Episode |
| `/v1/train` | POST | SAGE cycles |
| `/v1/distill` | POST | L3 team distillation |
| `/v1/evolve` | POST | L4 evolution (HITL-gated) |
| `/v1/proactive/tick` | POST | scheduler tick |
| `/v1/intentions` | POST | register a proactive intention |
| `/v1/status` | GET | runtime status |
| `/v1/skills` | GET | list skills |
| `/v1/audit` | GET | audit export (SIEM ingestion) |
| `/v1/hitl/pending` | GET | pending approvals |
| `/v1/hitl/{id}/decide` | POST | approve / reject |

Auth: `Authorization: Bearer <token>` issued by the identity provider
(HMAC or JIT/OBO scoped tokens); API-key mode via `X-API-Key`.

## Deployment

- **Docker**: `deploy/Dockerfile` (multi-stage, non-root user).
- **Compose**: `deploy/docker-compose.yml` (api + workspace volume).
- **Kubernetes**: `deploy/k8s/` (Deployment + Service + ConfigMap +
  Secret refs; no host mounts, dropped capabilities, read-only root FS).
- **systemd**: `deploy/rsirals.service` for bare-metal.

Secrets are read from environment variables named in the config
(`RSIRALS_MASTER_SECRET`, `RSIRALS_POLICY_API_KEY`, ...); never baked into
images or committed.

## Safety operations

- **Approving a harness variant**: `rsirals evolve` proposes candidates and
  emits a HITL request; approve via `rsirals audit` (file-based approver),
  the API, or your configured approver backend. Nothing goes live without it.
- **Rollback**: every mutating tool action creates a checkpoint; the
  rollback manager reverses effects in reverse order on demand.
- **Audit integrity**: `rsirals audit --verify` recomputes the hash chain;
  any tampering is detected (and quarantined with `AuditChainError`).
- **Right-to-erasure**: `DataResidencyPolicy.erase_subject(subject_id)`
  walks memory stores, transcripts and scrubs the audit log while
  preserving chain integrity (re-sealed hashes).

## Observability

- Traces export as OTLP-compatible JSON (W3C traceparent propagation).
- Metrics export in Prometheus text format (`/metrics` when enabled).
- FinOps: per team / workflow / business-unit cost aggregation with
  monthly budget alerts.

## Testing / CI

```bash
python -m compileall -q rsirals     # syntax gate
python -m pytest tests -q           # full suite, offline, ~25s
```

All tests are deterministic and offline (HTTP via `httpx.MockTransport`,
DNS via injected resolvers, seeded RNGs everywhere).
