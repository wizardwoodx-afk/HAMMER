/**
 * salesforce barrel: Salesforce enterprise connector — SOQL builder +
 * executor, sobjects CRUD + describe, Bulk API 2.0 orchestration, Platform
 * Events / CDC long-poll subscriptions with ReplayId resume, JWT-bearer +
 * refresh auth, API versioning and DailyApiRequests limits monitoring.
 * Import-standalone per connectors conventions.
 */
export * from './schemas.js';
export * from './soql.js';
export * from './auth.js';
export * from './api.js';
export * from './events.js';
export * from './connector.js';
