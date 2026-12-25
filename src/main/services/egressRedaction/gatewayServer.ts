import { EgressRedactor, type RedactionResult } from './redactor'

export interface RedactionReceipt {
  id: string
  timestamp: string
  promptHashBefore: string
  promptHashAfter: string
  tokensMasked: number
  endpoint: string
  disclaimer: string
}

export interface EgressGatewayStatus {
  enabled: boolean
  running: boolean
  port: number
  baseUrl: string
  totalRedactionsCount: number
  lastReceipt?: RedactionReceipt
  disclaimer: string
}

export class EgressRedactionGateway {
  private redactor = new EgressRedactor()
  private enabled = true
  private totalRedactionsCount = 0
  private receipts: RedactionReceipt[] = []
  private readonly DISCLAIMER = 'Covers LLM provider egress traffic only, never arbitrary subprocess HTTPS.'

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(value: boolean): void {
    this.enabled = value
  }

  redactContent(text: string): RedactionResult {
    if (!this.enabled) {
      return {
        redactedText: text,
        redactionMap: new Map(),
        reverseMap: new Map(),
        redactionCount: 0,
        promptHashBefore: '',
        promptHashAfter: ''
      }
    }

    const res = this.redactor.redact(text)
    if (res.redactionCount > 0) {
      this.totalRedactionsCount += res.redactionCount
      const receipt: RedactionReceipt = {
        id: `rcpt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        promptHashBefore: res.promptHashBefore,
        promptHashAfter: res.promptHashAfter,
        tokensMasked: res.redactionCount,
        endpoint: 'provider:streamCompletion',
        disclaimer: this.DISCLAIMER
      }
      this.receipts.unshift(receipt)
      if (this.receipts.length > 50) this.receipts.pop()
    }
    return res
  }

  restoreContent(text: string, reverseMap: Map<string, string>): string {
    if (!this.enabled || reverseMap.size === 0) return text
    return this.redactor.restore(text, reverseMap)
  }

  getStatus(): EgressGatewayStatus {
    return {
      enabled: this.enabled,
      running: this.enabled,
      port: 0,
      baseUrl: '',
      totalRedactionsCount: this.totalRedactionsCount,
      lastReceipt: this.receipts[0],
      disclaimer: this.DISCLAIMER
    }
  }

  getReceipts(): RedactionReceipt[] {
    return [...this.receipts]
  }
}

export const egressGateway = new EgressRedactionGateway()
