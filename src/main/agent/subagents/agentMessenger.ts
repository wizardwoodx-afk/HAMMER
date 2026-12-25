/**
 * Peer-to-peer agent messenger and topic channel bus for SelfImpulse.
 */

export interface AgentMessage {
  id: string
  fromAgentId: string
  toAgentId?: string
  channel?: string
  body: string
  timestamp: string
}

export class AgentMessenger {
  private readonly messages: AgentMessage[] = []
  private readonly listeners = new Map<string, Set<(msg: AgentMessage) => void>>()
  private counter = 0

  send(input: Omit<AgentMessage, 'id' | 'timestamp'>): AgentMessage {
    this.counter += 1
    const msg: AgentMessage = {
      ...input,
      id: `msg_${this.counter}`,
      timestamp: new Date().toISOString()
    }
    this.messages.push(msg)

    if (msg.toAgentId) {
      this.listeners.get(`agent:${msg.toAgentId}`)?.forEach((cb) => cb(msg))
    }
    if (msg.channel) {
      this.listeners.get(`channel:${msg.channel}`)?.forEach((cb) => cb(msg))
    }
    return msg
  }

  subscribeAgent(agentId: string, cb: (msg: AgentMessage) => void): () => void {
    const key = `agent:${agentId}`
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(cb)
    return () => set?.delete(cb)
  }

  subscribeChannel(channel: string, cb: (msg: AgentMessage) => void): () => void {
    const key = `channel:${channel}`
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(cb)
    return () => set?.delete(cb)
  }

  history(limit = 50): AgentMessage[] {
    return this.messages.slice(-limit)
  }
}

export const agentMessenger = new AgentMessenger()
