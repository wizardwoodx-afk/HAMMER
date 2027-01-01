/**
 * SelfImpulse — the unified security composition (barrel).
 *
 * - {@link SecurityShell} owns one unlock state over every attached service.
 * - {@link AppLockController} drives locking on idle / suspend / hidden.
 * - {@link SecurityIpcRegistry} is the schema-validated, rate-limited channel
 *   registry; {@link SECURITY_SHELL_IPC_SPECS} is this app's channel plan.
 * - {@link buildHardenedBootPlan} / {@link auditBootPlan} hold the fuses, CSP
 *   and webPreferences baseline and report drift against it.
 */

export * from './errors'
export * from './appLock'
export * from './securityShell'
export * from './ipcRegistry'
export * from './ipcPlan'
export * from './bootPlan'
