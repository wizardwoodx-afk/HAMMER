# Deployment

## Topologies

1. **Single node (self-hosted)**: InProcessKms + InMemory state +
   ReferenceSandboxRuntime. Suitable for pilot/POC.
2. **Standard cluster**: external KMS (HSM-backed), Postgres state store,
   containerd/Firecracker sandbox backend, SIEM webhook.
3. **Sovereign (EU-only)**: eu-residency models only (mistral-*-eu or
   on-prem llama), EU connectors only, CMEK under customer control.

## Configuration order

1. `KMS` — create tenant KEKs (dual control: two admin tokens)
2. `Identity` — federate the IdP (SAML/OIDC), install role → group mapping
3. `Policies` — baseline pack + department packs (src/policies/)
4. `Connectors` — registerAllConnectors(gateway, policy, audit)
5. `Proactive` — issue autonomy certificates, connect signal sources
6. `SIEM` — point the exporter at the webhook with the shared secret

## Kubernetes

See `deploy/k8s/` for the Namespace, ConfigMap, Secret refs, Deployment
(2+ replicas) and Service. Helm values in `deploy/helm/values.yaml`.

## Observability wiring

- `TraceCollector.exportTrace` → OTLP collector → Coralogix/Tempo
- `AuditLog` → `SiemExporter` → Splunk HEC / Sentinel / Datadog
- `FinOpsLedger.report` → CloudZero-class allocation dashboards

## EU AI Act Article 50 disclosure

Customer-facing channels MUST render `AI_DISCLOSURE_TEXTS.web`. The
compliance module's `aiDisclosureRequired(channel)` decides where the
banner is mandatory (web + proactive since Aug 2026).
