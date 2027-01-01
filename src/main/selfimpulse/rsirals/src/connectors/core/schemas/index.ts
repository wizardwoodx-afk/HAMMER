/**
 * Connectors schema barrel: message, record, auth and event schemas.
 * Every runtime payload crossing a connector boundary is validated against
 * one of these (Zod 4, per repo conventions).
 */
export * from './message.js';
export * from './record.js';
export * from './auth.js';
export * from './events.js';
