# Security model

## Identity: agents are first-class principals

- Humans, agent NHIs (non-human identities) and services are all
  `Principal`s with attributes and scopes (`rsirals/security/identity.py`).
- **JIT credentials**: short-lived scoped tokens (default TTL 900s) replace
  static API keys. Delegation follows OAuth-2.0-style On-Behalf-Of:
  effective scopes = intersection of the parent's scopes and the requested
  ones. Delegation chains are embedded and capped at depth 8.
- Revocation is immediate and permanent; a revoked principal id cannot be
  re-registered.

## Authorization: query-time RBAC + ABAC, field-level

- Role hierarchy (admin > operator/auditor > agent/sub_agent > readonly)
  with deny-overrides (`rbac.py`).
- Attribute rules with a small safe DSL (`subject.team == "platform"`,
  `env.hour >= 9`) evaluated at query time against principal, resource and
  environment attributes (`abac.py`). Explicit deny beats allow at the same
  priority; default deny.
- Field-level scopes: `data:customers:name,email` grants project only those
  fields; obligations (`drop:ssn`, `mask:salary`) are attached to every
  allow decision and enforced by `QueryTimeEnforcer.filter_fields`.

## Data protection

- **Pre-inference PII/PHI masking**: every untrusted text crossing the
  policy boundary is scanned by a 20+ detector bank (email, phone, SSN,
  Luhn-validated cards, checksum-validated IBAN/ABA, MRN, health-plan ids,
  keys/tokens) with typed placeholders; the mapping lives in a TTL'd,
  access-audited vault so tasks still complete without raw PII reaching the
  model (`pii.py`).
- **Ciphertext at rest**: `SecretBox` provides authenticated encryption
  (encrypt-then-MAC over an HMAC-SHA256 CTR keystream — a stdlib-only
  construction; production deployments can swap in a `cryptography`-backed
  cipher) with key rotation via `KeyRing` and in-place key zeroisation.
- **Data residency**: classification-aware region allowlists with
  mask-before-cross obligations and a right-to-erasure coordinator that
  walks every registered store (`residency.py`).

## Runtime safety

- **Constitution**: ~25 embedded rules (no secret exfiltration, no
  unapproved self-modification, no audit deletion, human-only actions,
  cost caps...) evaluated on every action with deny-overrides.
- **Gates**: tool-risk, irreversible-action (HITL), cost budget, rate,
  data-egress and new-skill gates compose into a pipeline; LOW auto-approves,
  HIGH/CRITICAL queue human approval.
- **Injection defense**: 30+ pattern detector over web/document/tool
  outputs and agent cards, with confidence scores, span quarantine and
  false-positive guards; sanitized content is re-scanned, never trusted.
- **Sandbox**: AST-whitelist Python execution (no imports outside the safe
  set, no dunders, no eval/exec/open, step/recursion/output caps) — the
  same validator gates every skill saved to the library.
- **ProbGuard**: rolling per-session risk features (high-risk tool rate,
  injection findings, denials, error rate, cost rate) feed a deterministic,
  explainable logistic model; sessions drifting past 0.75 are paused pending
  human approval.
- **Audit**: append-only hash-chained event log (SHA-256 over canonical
  JSON + prev-hash), with SIEM export, chain verification and
  integrity-preserving erasure scrubbing.
- **Rollback**: checkpoints before every mutating action with registered
  compensators (file restore, skill version removal, config snapshot)
  executed in reverse order.

## The L4 hard rule

Self-modification (loop 4) proposes only *structured* patches — add/remove
tool, routing knob tweaks, guardrail threshold changes, prompt edits —
validated against a patch schema. Every candidate is evaluated against
frozen benchmark suites (the safety suite must not regress AT ALL), admitted
only above the baseline ratio, and **never activated without explicit human
approval**. The full lineage of variants is archived for branching and
forensic review.
