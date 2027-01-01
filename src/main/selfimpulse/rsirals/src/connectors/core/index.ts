/**
 * Connectors core barrel: the shared foundation for the personal and
 * enterprise connector suites. Every module under src/connectors imports
 * from here — ports (AppConnector/ChannelConnector/DataConnector/AuthProvider),
 * schemas, message mapping, auth, connection, rate limits, safety bridge,
 * registry, errors, and the offline mock kit. Import-standalone per
 * CONVENTIONS.md; only rsirals-core + src/safety ports are consumed.
 */
export * from './ports.js';
export * from './errors/index.js';
export * from './schemas/index.js';
export * from './message-mapping/index.js';
export * from './auth/index.js';
export * from './connection/index.js';
export * from './ratelimits/index.js';
export * from './safety-bridge/index.js';
export * from './registry/index.js';
export * from './mock-kit/index.js';
