/**
 * The AG-UI bridge: pure mapping between SelfImpulse's TaskEvent/approval
 * stream and the AG-UI protocol, plus the transport seam a later slice would
 * implement. No socket, server or port lives in this directory.
 */
export * from './types'
export * from './ids'
export * from './limits'
export * from './sanitize'
export * from './project'
export * from './schemas'
export * from './outbound'
export * from './inbound'
export * from './a2ui'
export * from './transport'
