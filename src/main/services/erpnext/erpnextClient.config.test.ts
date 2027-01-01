import { describe, expect, it } from 'vitest'
import {
  ERPNextClient,
  ERPNextNotConfiguredError,
  erpnextClient
} from './erpnextClient'
import {
  erpnextCreateDocTool,
  erpnextGetDocTool,
  erpnextQueryTool,
  erpnextRunReportTool,
  erpnextUpdateDocTool
} from '../../agent/tools/erpnextTools'
import type { ToolContext } from '../../agent/tools/types'

/**
 * B002 regression suite.
 *
 * The product promise is that ERPNext data shown to a person came from their
 * own instance. A client with no configuration must therefore refuse, not
 * answer from a sample store. These tests pin that at both layers: the client
 * raises, and the agent tool reports an error instead of records.
 */

const ctx = {} as ToolContext

describe('ERPNext client without configuration', () => {
  const client = new ERPNextClient()

  it('reports itself unconfigured and mock-disabled', () => {
    expect(client.isConfigured()).toBe(false)
    expect(client.isMockEnabled()).toBe(false)
  })

  it('refuses query rather than returning sample records', async () => {
    await expect(client.query('Customer')).rejects.toBeInstanceOf(ERPNextNotConfiguredError)
  })

  it('refuses getDoc rather than returning a seeded document', async () => {
    await expect(client.getDoc('Customer', 'CUST-001')).rejects.toBeInstanceOf(ERPNextNotConfiguredError)
  })

  it('refuses createDoc rather than writing into a sample store', async () => {
    await expect(client.createDoc('Customer', { customer_name: 'X' })).rejects.toBeInstanceOf(
      ERPNextNotConfiguredError
    )
  })

  it('refuses updateDoc and submitDoc', async () => {
    await expect(client.updateDoc('Customer', 'CUST-001', {})).rejects.toBeInstanceOf(
      ERPNextNotConfiguredError
    )
    await expect(client.submitDoc('Sales Invoice', 'ACC-SINV-2026-0001')).rejects.toBeInstanceOf(
      ERPNextNotConfiguredError
    )
  })

  it('refuses runReport rather than returning a simulated ledger', async () => {
    await expect(client.runReport('Accounts Receivable')).rejects.toBeInstanceOf(
      ERPNextNotConfiguredError
    )
  })
})

describe('ERPNext agent tools without configuration', () => {
  it('returns an error result for query instead of fabricated records', async () => {
    const res = (await erpnextQueryTool.execute({ doctype: 'Customer', limit: 10 }, ctx)) as {
      status?: string
      isError?: boolean
      content?: string
      records?: unknown[]
    }
    expect(res.isError).toBe(true)
    expect(res.status).toBe('error')
    expect(res.records).toBeUndefined()
    expect(String(res.content)).toMatch(/not configured/i)
  })

  it('returns an error result for get_doc', async () => {
    const res = (await erpnextGetDocTool.execute(
      { doctype: 'Customer', name: 'CUST-001' },
      ctx
    )) as { isError?: boolean; content?: string; document?: unknown }
    expect(res.isError).toBe(true)
    expect(res.document).toBeUndefined()
    expect(String(res.content)).toMatch(/not configured/i)
  })

  it('returns an error result for create_doc', async () => {
    const res = (await erpnextCreateDocTool.execute(
      { doctype: 'Customer', data: { customer_name: 'X' } },
      ctx
    )) as { isError?: boolean; content?: string }
    expect(res.isError).toBe(true)
    expect(String(res.content)).toMatch(/not configured/i)
  })

  it('returns an error result for update and report', async () => {
    const upd = (await erpnextUpdateDocTool.execute(
      { doctype: 'Customer', name: 'CUST-001', data: {} },
      ctx
    )) as { isError?: boolean }
    const rep = (await erpnextRunReportTool.execute({ reportName: 'Trial Balance' }, ctx)) as {
      isError?: boolean
    }
    expect(upd.isError).toBe(true)
    expect(rep.isError).toBe(true)
  })
})

describe('mock opt-in stays explicit', () => {
  it('does not seed until enableMockStore is called', () => {
    const fresh = new ERPNextClient()
    expect(fresh.isMockEnabled()).toBe(false)
    fresh.enableMockStore()
    expect(fresh.isMockEnabled()).toBe(true)
  })

  it('the process-wide client is not mock-enabled by default', () => {
    // The singleton is shared with the tool tests in this run, so this asserts
    // the constructor default rather than the live singleton state.
    expect(new ERPNextClient().isMockEnabled()).toBe(false)
    expect(erpnextClient).toBeInstanceOf(ERPNextClient)
  })
})