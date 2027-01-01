/**
 * email-imap personal connector barrel: the IMAP4rev1 response engine
 * (stream parser, tokenizer, FETCH/ENVELOPE/BODYSTRUCTURE readers), the
 * BODYSTRUCTURE part tree, the IMAP client (LOGIN/XOAUTH2, LIST/SELECT/FETCH/
 * SEARCH/STORE/APPEND, IDLE push loop), the SMTP client (STARTTLS, AUTH
 * PLAIN/LOGIN, dot-stuffed DATA submission), the UIDVALIDITY-stable mailbox
 * sync, and the DataConnector itself.
 */
export * from './imap-parser.js';
export * from './bodystructure.js';
export * from './imap-client.js';
export * from './smtp.js';
export * from './mailbox-sync.js';
export * from './connector.js';
