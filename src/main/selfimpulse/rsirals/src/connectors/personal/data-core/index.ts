/**
 * Personal DATA connectors barrel: shared HTTP plumbing + the BaseDataConnector
 * lifecycle used by gmail/, gdrive/, gcalendar/, github/, notion/ and
 * email-imap/. Platform connectors are exported from their own barrels and
 * registered by personal/data-index.ts.
 */
export * from './http.js';
export * from './base.js';
