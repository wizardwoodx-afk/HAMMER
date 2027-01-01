/**
 * SelfImpulse Enterprise Secret Broker: Just-In-Time Credential Injection.
 * Scoped, short-lived credentials strictly inside the tool execution sandbox.
 */

export interface SecretDescriptor {
  key: string
  secretValue: string
  scope: string[]
  expiresAt?: number
}

export class SelfImpulseSecretBroker {
  private vault: Map<string, SecretDescriptor> = new Map()

  public registerSecret(key: string, value: string, scope: string[] = ['*'], ttlMs?: number): void {
    this.vault.set(key, {
      key,
      secretValue: value,
      scope,
      expiresAt: ttlMs ? Date.now() + ttlMs : undefined
    })
  }

  public injectCredentials(
    toolName: string,
    environment: Record<string, string> = {}
  ): Record<string, string> {
    const injectedEnv = { ...environment }
    const now = Date.now()

    for (const [key, descriptor] of Array.from(this.vault.entries())) {
      if (descriptor.expiresAt && descriptor.expiresAt <= now) {
        this.vault.delete(key)
        continue
      }

      const inScope = descriptor.scope.some(
        (s) => s === '*' || s === toolName || toolName.startsWith(s.replace('*', ''))
      )

      if (inScope) {
        injectedEnv[key] = descriptor.secretValue
      }
    }

    return injectedEnv
  }

  public scrubSecrets(output: string): string {
    let scrubbed = output
    for (const descriptor of Array.from(this.vault.values())) {
      if (descriptor.secretValue && descriptor.secretValue.length > 4) {
        scrubbed = scrubbed.split(descriptor.secretValue).join('[BROKER_SCRUBBED_SECRET]')
      }
    }
    return scrubbed
  }

  public revoke(key: string): boolean {
    return this.vault.delete(key)
  }

  public clear(): void {
    this.vault.clear()
  }
}
