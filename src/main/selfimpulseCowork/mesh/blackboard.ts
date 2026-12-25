/**
 * SelfImpulse Enterprise Blackboard: Typed, Versioned Shared Memory with Per-Key ACLs.
 */

import {
  BlackboardEntry,
  SelfImpulseAgentRole,
  SelfImpulseDataClass
} from '../../../shared/selfimpulseCowork/contracts'

const DATA_CLASS_ORDER: Record<SelfImpulseDataClass, number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3
}

export class SelfImpulseBlackboard {
  private entries: Map<string, BlackboardEntry> = new Map()

  public write(
    key: string,
    value: unknown,
    writer: {
      agentId: string
      role: SelfImpulseAgentRole
      clearance: SelfImpulseDataClass
      runId: string
    },
    options?: {
      allowedReaderRoles?: SelfImpulseAgentRole[]
      clearanceOverride?: SelfImpulseDataClass
    }
  ): BlackboardEntry {
    const existing = this.entries.get(key)
    const version = existing ? existing.version + 1 : 1
    const clearance = options?.clearanceOverride || writer.clearance

    if (DATA_CLASS_ORDER[clearance] > DATA_CLASS_ORDER[writer.clearance]) {
      throw new Error(`Clearance violation: Writer with ${writer.clearance} clearance cannot write ${clearance} data`)
    }

    const entry: BlackboardEntry = {
      key,
      value,
      version,
      writerAgentId: writer.agentId,
      clearance,
      allowedReaderRoles: options?.allowedReaderRoles,
      createdAt: existing ? existing.createdAt : Date.now(),
      updatedAt: Date.now(),
      provenance: {
        runId: writer.runId
      }
    }

    this.entries.set(key, entry)
    return entry
  }

  public read(
    key: string,
    reader: {
      agentId: string
      role: SelfImpulseAgentRole
      clearance: SelfImpulseDataClass
    }
  ): { value: unknown; clearance: SelfImpulseDataClass; version: number } | null {
    const entry = this.entries.get(key)
    if (!entry) return null

    if (DATA_CLASS_ORDER[entry.clearance] > DATA_CLASS_ORDER[reader.clearance]) {
      throw new Error(
        `Clearance denied: Reader with ${reader.clearance} clearance cannot access ${entry.clearance} key '${key}'`
      )
    }

    if (entry.allowedReaderRoles && entry.allowedReaderRoles.length > 0) {
      if (!entry.allowedReaderRoles.includes(reader.role)) {
        throw new Error(`ACL denied: Role '${reader.role}' is not in allowed readers for key '${key}'`)
      }
    }

    return {
      value: entry.value,
      clearance: entry.clearance,
      version: entry.version
    }
  }

  public listKeys(readerClearance: SelfImpulseDataClass): string[] {
    const readerOrder = DATA_CLASS_ORDER[readerClearance]
    return Array.from(this.entries.values())
      .filter((e) => DATA_CLASS_ORDER[e.clearance] <= readerOrder)
      .map((e) => e.key)
  }

  public getSnapshot(): BlackboardEntry[] {
    return Array.from(this.entries.values())
  }
}
