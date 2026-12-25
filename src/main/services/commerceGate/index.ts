/**
 * Commerce Gate - the ordered, fail-closed checkout gate and its
 * hash-chained receipt ledger.
 *
 * Public surface:
 *
 *  - `CommerceGate` / `commerceGate(opts)` - the composed service:
 *    `evaluate(intent)`, `resolveHold({approvalId, intent})`,
 *    `noteDecision(...)`, receipt reads/verify/replay, and the merchant
 *    allowlist + category cap editors.
 *  - `OrderedCheckoutGate` - the ordered step engine on its own (typed
 *    refusals for skipped/reordered checks, recorded step trails).
 *  - `ReceiptLedger` - the append-only hash-chained ledger on its own
 *    (verify/replay, idempotency keys, amount/currency normalization).
 *  - The ports (`CommerceApprovalPort`, `CommerceBudgetPort`,
 *    `CommerceAuditPort`, `CommerceEventPort`) and their in-folder adapters
 *    (`MemoryCommerceApprovalPort`, `budgetPortFromWakeQueue`,
 *    `auditPortFromRuntimeAudit`).
 *
 * Wiring into the runtime (agentSystems, tools, IPC) happens outside this
 * folder; nothing here is a singleton.
 */
export * from './errors'
export * from './money'
export * from './merchantIdentity'
export * from './checkoutIntent'
export * from './verdict'
export * from './ports'
export * from './durableJson'
export * from './merchantAllowlist'
export * from './spendLimits'
export * from './receiptChain'
export * from './receiptLedger'
export * from './orderedCheckoutGate'
export * from './holdRegistry'
export * from './checkoutSteps'
export * from './commerceGate'
