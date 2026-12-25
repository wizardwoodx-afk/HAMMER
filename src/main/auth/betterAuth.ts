import { safeStorage, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import crypto from 'node:crypto'
import type { AuthConnectInput, AuthProviderInfo, AuthState } from '@shared/types'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'

/**
 * F-17: the OAuth callback renders provider-supplied error text into an HTML
 * page. The `error` query parameter and the token endpoint's `error_description`
 * are attacker-influenced, so they must be escaped before entering markup —
 * otherwise a crafted callback URL is a reflected-XSS vector against the
 * loopback callback page.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

interface StoredSession {
  providerId: 'github' | 'google' | 'microsoft' | 'discord' | 'gitlab'
  username: string
  email: string
  avatarUrl?: string
  encryptedToken: string
  lastAuthenticated: string
}

interface StoredAuthConfig {
  clientIds: Record<string, string>
  encryptedSecrets: Record<string, string>
}

const PROVIDERS_METADATA: Record<
  string,
  {
    name: string
    description: string
    icon: string
    authUrl: string
    tokenUrl: string
    userUrl: string
    scopes: string[]
  }
> = {
  github: {
    name: 'GitHub',
    description: 'Sync pull requests, issues, commits, and personal repositories.',
    icon: 'github',
    authUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userUrl: 'https://api.github.com/user',
    scopes: ['read:user', 'user:email', 'repo']
  },
  google: {
    name: 'Google Identity',
    description: 'Access Google Docs, Drive, Gmail messages, and calendar agendas.',
    icon: 'google',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userUrl: 'https://www.googleapis.com/oauth2/v2/userinfo',
    scopes: ['openid', 'email', 'profile']
  },
  microsoft: {
    name: 'Microsoft 365 / Azure AD',
    description: 'Enterprise SSO, Outlook mail, OneDrive files, and Teams channels.',
    icon: 'microsoft',
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    userUrl: 'https://graph.microsoft.com/v1.0/me',
    scopes: ['openid', 'email', 'profile', 'User.Read']
  },
  discord: {
    name: 'Discord Community',
    description: 'Identity verification, channel webhooks, and team announcements.',
    icon: 'discord',
    authUrl: 'https://discord.com/api/oauth2/authorize',
    tokenUrl: 'https://discord.com/api/oauth2/token',
    userUrl: 'https://discord.com/api/users/@me',
    scopes: ['identify', 'email']
  },
  gitlab: {
    name: 'GitLab Self-Hosted & Cloud',
    description: 'DevOps pipelines, merge requests, container registries, and git repos.',
    icon: 'gitlab',
    authUrl: 'https://gitlab.com/oauth/authorize',
    tokenUrl: 'https://gitlab.com/oauth/token',
    userUrl: 'https://gitlab.com/api/v4/user',
    scopes: ['read_user', 'openid', 'email']
  }
}

export class ImpulseSecureAuthManager {
  private sessions: Map<string, StoredSession> = new Map()
  private clientIds: Map<string, string> = new Map()
  private clientSecrets: Map<string, string> = new Map()
  private initialized = false
  private activeLoopbackServers: Map<string, Server> = new Map()
  private pendingPkceStates: Map<string, { state: string; verifier: string }> = new Map()

  private getSessionsFile(): string {
    return join(getPaths().root, 'auth_sessions.json')
  }

  private getConfigFile(): string {
    return join(getPaths().root, 'auth_config.json')
  }

  private async init(): Promise<void> {
    if (this.initialized) return
    try {
      const file = this.getSessionsFile()
      const raw = await fs.readFile(file, 'utf8')
      const json = JSON.parse(raw) as StoredSession[]
      if (Array.isArray(json)) {
        for (const s of json) {
          if (s.providerId) this.sessions.set(s.providerId, s)
        }
      }
    } catch {
      // Clean slate if file does not exist yet
    }

    let rawConfig: string
    let config: StoredAuthConfig | null
    try {
      const configFile = this.getConfigFile()
      rawConfig = await fs.readFile(configFile, 'utf8')
      config = JSON.parse(rawConfig) as StoredAuthConfig
    } catch {
      // No readable config yet: start with no client credentials.
      config = null
    }
    if (config) {
      if (config.clientIds) {
        for (const [k, v] of Object.entries(config.clientIds)) {
          this.clientIds.set(k, v)
        }
      }
      if (config.encryptedSecrets) {
        // Fail closed: an unreadable sealed secret is dropped, never treated
        // as plaintext. The legacy base64 fallback is intentionally NOT tried,
        // so a pre-fix plaintext entry cannot be decrypted or re-persisted;
        // the user must reconnect and re-enter the secret.
        for (const [k, v] of Object.entries(config.encryptedSecrets)) {
          try {
            this.clientSecrets.set(k, this.decrypt(v))
          } catch {
            // Drop undecryptable secrets; they will be re-entered on reconnect.
          }
        }
      }
    }

    this.initialized = true
  }

  private async persist(): Promise<void> {
    // Serialize secrets first: if encryption fails the helper throws before
    // any file is written, so a plaintext fallback never reaches disk.
    const config: StoredAuthConfig = {
      clientIds: Object.fromEntries(this.clientIds.entries()),
      encryptedSecrets: Object.fromEntries(
        Array.from(this.clientSecrets.entries()).map(([k, v]) => [k, this.encrypt(v)])
      )
    }
    const list = Array.from(this.sessions.values())
    const file = this.getSessionsFile()
    /* Both files are security state: a torn sessions file signs the operator
     * out, and a torn config file loses encrypted client secrets. Replace each
     * whole, and let the failure surface rather than leaving half a file. */
    await atomicWriteFile(file, JSON.stringify(list, null, 2), { mode: 0o600 })
    await atomicWriteFile(this.getConfigFile(), JSON.stringify(config, null, 2), {
      mode: 0o600
    })
  }

  private encrypt(value: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(
        'Secure storage is unavailable, so the secret was not saved. Unlock the OS keychain and try again.'
      )
    }
    try {
      return safeStorage.encryptString(value).toString('base64')
    } catch {
      throw new Error(
        'Secure storage failed to encrypt the secret, so it was not saved. Unlock the OS keychain and try again.'
      )
    }
  }

  private decrypt(base64: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(
        'Secure storage is unavailable, so the stored secret cannot be read. Unlock the OS keychain and try again.'
      )
    }
    try {
      return safeStorage.decryptString(Buffer.from(base64, 'base64'))
    } catch {
      throw new Error(
        'Secure storage failed to decrypt the stored secret. It may be corrupted or from another device; sign in again.'
      )
    }
  }

  /**
   * Generates standard RFC 7636 PKCE code_verifier and code_challenge.
   */
  generatePkce(): { verifier: string; challenge: string; state: string } {
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const state = crypto.randomBytes(16).toString('hex')
    return { verifier, challenge, state }
  }

  async getStatus(): Promise<AuthState> {
    await this.init()
    const encryptionAvailable = (() => {
      try {
        return safeStorage.isEncryptionAvailable()
      } catch {
        return false
      }
    })()

    const providers: AuthProviderInfo[] = Object.entries(PROVIDERS_METADATA).map(
      ([id, meta]) => {
        const session = this.sessions.get(id)
        return {
          id: id as AuthProviderInfo['id'],
          name: meta.name,
          description: meta.description,
          icon: meta.icon,
          connected: Boolean(session),
          clientIdConfigured: Boolean(this.clientIds.get(id)),
          username: session?.username,
          email: session?.email,
          avatarUrl: session?.avatarUrl,
          lastAuthenticated: session?.lastAuthenticated
        }
      }
    )

    const firstConnected = Array.from(this.sessions.values())[0]

    return {
      enabled: true,
      encryptionAvailable,
      providers,
      activeUser: firstConnected
        ? {
            name: firstConnected.username,
            email: firstConnected.email,
            avatarUrl: firstConnected.avatarUrl,
            provider: firstConnected.providerId
          }
        : undefined
    }
  }

  /**
   * Verify token against the provider API and extract verified identity.
   */
  private async fetchProfileFromToken(
    providerId: string,
    token: string
  ): Promise<{ username: string; email: string; avatarUrl?: string }> {
    const meta = PROVIDERS_METADATA[providerId]
    if (!meta) throw new Error(`Unknown provider: ${providerId}`)

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': 'SelfImpulse-Desktop-Agent/1.0'
    }

    const res = await fetch(meta.userUrl, { headers })
    if (!res.ok) {
      throw new Error(
        `Failed to verify token with ${meta.name} (HTTP ${res.status}: ${res.statusText}). Check that the token is valid and not expired.`
      )
    }

    const data = (await res.json()) as {
      name?: string
      login?: string
      email?: string
      avatar_url?: string
      picture?: string
      displayName?: string
      userPrincipalName?: string
      mail?: string
      username?: string
      avatar?: string
      id?: string | number
    }

    switch (providerId) {
      case 'github':
        return {
          username: data.name || data.login || 'GitHub User',
          email: data.email || `${data.login}@users.noreply.github.com`,
          avatarUrl: data.avatar_url
        }
      case 'google':
        return {
          username: data.name || data.email || 'Google User',
          email: data.email || 'google-user@identity',
          avatarUrl: data.picture
        }
      case 'microsoft':
        return {
          username: data.displayName || data.userPrincipalName || 'Microsoft User',
          email: data.mail || data.userPrincipalName || 'microsoft-user@identity'
        }
      case 'discord':
        return {
          username: data.username || 'Discord User',
          email: data.email || `${data.username}@discord`,
          avatarUrl: data.avatar
            ? `https://cdn.discordapp.com/avatars/${data.id}/${data.avatar}.png`
            : undefined
        }
      case 'gitlab':
        return {
          username: data.name || data.username || 'GitLab User',
          email: data.email || `${data.username}@gitlab`,
          avatarUrl: data.avatar_url
        }
      default:
        return {
          username: `${meta.name} User`,
          email: `${providerId}-user@local`
        }
    }
  }

  async connect(input: AuthConnectInput): Promise<AuthState> {
    await this.init()
    const meta = PROVIDERS_METADATA[input.providerId]
    if (!meta) throw new Error(`Provider "${input.providerId}" is not supported.`)

    // Save client credentials if supplied
    if (input.clientId) {
      this.clientIds.set(input.providerId, input.clientId.trim())
    }
    if (input.clientSecret) {
      this.clientSecrets.set(input.providerId, input.clientSecret.trim())
    }

    // Path A: Manual Personal Access Token / Bearer Token
    if (input.manualToken?.trim()) {
      const cleanToken = input.manualToken.trim()
      const profile = await this.fetchProfileFromToken(input.providerId, cleanToken)
      const encryptedToken = this.encrypt(cleanToken)
      const session: StoredSession = {
        providerId: input.providerId,
        username: profile.username,
        email: profile.email,
        avatarUrl: profile.avatarUrl,
        encryptedToken,
        lastAuthenticated: new Date().toISOString()
      }
      this.sessions.set(input.providerId, session)
      await this.persist()
      return this.getStatus()
    }

    // Path B: Real PKCE Loopback Authorization Flow
    const clientId = input.clientId?.trim() || this.clientIds.get(input.providerId)
    if (!clientId) {
      throw new Error(
        `OAuth Client ID not found for ${meta.name}. Please enter your OAuth Client ID or a Personal Access Token to connect.`
      )
    }

    await this.performPkceFlow(input.providerId, clientId)
    return this.getStatus()
  }

  /**
   * Spawns a local loopback HTTP server and opens system browser for PKCE exchange.
   */
  private performPkceFlow(providerId: string, clientId: string): Promise<void> {
    const meta = PROVIDERS_METADATA[providerId]
    const { verifier, challenge, state } = this.generatePkce()

    // Cancel existing loopback server for this provider if any
    const existing = this.activeLoopbackServers.get(providerId)
    if (existing) {
      existing.close()
      this.activeLoopbackServers.delete(providerId)
    }

    // Store state and verifier for validation (one-time use)
    const pkceState = { state, verifier }
    this.pendingPkceStates.set(providerId, pkceState)

    return new Promise<void>((resolve, reject) => {
      const server = createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
          if (reqUrl.pathname !== '/callback') {
            res.writeHead(404, { 'Content-Type': 'text/plain' })
            res.end('Not Found')
            return
          }

          // Validate Origin/Referer header to prevent local process interception
          const origin = req.headers.origin || req.headers.referer
          if (!origin) {
            res.writeHead(403, { 'Content-Type': 'text/html' })
            res.end('<h3>Forbidden: Missing Origin/Referer</h3>')
            cleanup()
            reject(new Error('OAuth callback missing Origin/Referer header'))
            return
          }
          const originUrl = new URL(origin)
          if (originUrl.hostname !== '127.0.0.1' && originUrl.hostname !== 'localhost') {
            res.writeHead(403, { 'Content-Type': 'text/html' })
            res.end('<h3>Forbidden: Invalid Origin</h3>')
            cleanup()
            reject(new Error('OAuth callback from invalid origin: ' + originUrl.hostname))
            return
          }

          // Retrieve and validate stored state (one-time use)
          const stored = this.pendingPkceStates.get(providerId)
          if (!stored) {
            res.writeHead(400, { 'Content-Type': 'text/html' })
            res.end('<h3>Invalid State: No pending PKCE flow</h3>')
            cleanup()
            reject(new Error('No pending PKCE flow for provider'))
            return
          }
          this.pendingPkceStates.delete(providerId)

          const returnedState = reqUrl.searchParams.get('state')
          const code = reqUrl.searchParams.get('code')
          const error = reqUrl.searchParams.get('error')

          if (error) {
            res.writeHead(400, { 'Content-Type': 'text/html' })
            // F-17: never reflect the raw query value into HTML.
            res.end(`<h3>Authentication Failed</h3><p>${escapeHtml(error)}</p>`)
            cleanup()
            reject(new Error(`OAuth Provider Error: ${error}`))
            return
          }

          if (returnedState !== stored.state || !code) {
            res.writeHead(400, { 'Content-Type': 'text/html' })
            res.end(`<h3>Invalid State or Missing Code</h3>`)
            cleanup()
            reject(new Error('OAuth state mismatch or missing authorization code.'))
            return
          }

          // Exchange authorization code for access token using stored verifier
          const port = (server.address() as AddressInfo | null)?.port
          const redirectUri = `http://127.0.0.1:${port}/callback`

          const clientSecret = this.clientSecrets.get(providerId)
          const bodyParams: Record<string, string> = {
            client_id: clientId,
            code,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
            code_verifier: stored.verifier
          }
          if (clientSecret) {
            bodyParams.client_secret = clientSecret
          }

          const tokenRes = await fetch(meta.tokenUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
              'User-Agent': 'SelfImpulse-Desktop-Agent/1.0'
            },
            body: new URLSearchParams(bodyParams).toString()
          })

          const tokenData = (await tokenRes.json()) as Record<string, unknown>
          const accessToken =
            (typeof tokenData.access_token === 'string' ? tokenData.access_token : undefined) ||
            (typeof tokenData.id_token === 'string' ? tokenData.id_token : undefined) ||
            (typeof tokenData === 'string'
              ? new URLSearchParams(tokenData).get('access_token')
              : null)

          if (!accessToken) {
            const errDetail =
              (typeof tokenData.error_description === 'string' ? tokenData.error_description : undefined) ||
              (typeof tokenData.error === 'string' ? tokenData.error : undefined) ||
              'Token exchange failed'
            res.writeHead(400, { 'Content-Type': 'text/html' })
            // F-17: the token endpoint's error text is untrusted too.
            res.end(`<h3>Token Exchange Failed</h3><p>${escapeHtml(errDetail)}</p>`)
            cleanup()
            reject(new Error(`Token exchange failed: ${errDetail}`))
            return
          }

          // Fetch verified user profile
          const profile = await this.fetchProfileFromToken(providerId, accessToken)

          // Encrypt and persist session
          const session: StoredSession = {
            providerId: providerId as StoredSession['providerId'],
            username: profile.username,
            email: profile.email,
            avatarUrl: profile.avatarUrl,
            encryptedToken: this.encrypt(accessToken),
            lastAuthenticated: new Date().toISOString()
          }
          this.sessions.set(providerId, session)
          await this.persist()

          res.writeHead(200, { 'Content-Type': 'text/html' })
          res.end(`
            <html>
              <head><title>SelfImpulse Authentication</title></head>
              <body style="font-family: system-ui, sans-serif; background: #121212; color: #eee; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;">
                <div style="background: #1e1e1e; padding: 32px 40px; border-radius: 12px; border: 1px solid #333; text-align: center; max-width: 400px;">
                  <h2 style="margin: 0 0 12px 0; color: #fff;">Authentication Successful</h2>
                  <p style="color: #aaa; font-size: 14px; line-height: 1.5;">You have securely authenticated with ${meta.name}. You may close this tab and return to SelfImpulse.</p>
                </div>
              </body>
            </html>
          `)

          cleanup()
          resolve()
        } catch (err) {
          cleanup()
          reject(err)
        }
      })

      const cleanup = () => {
        try {
          server.close()
        } catch {}
        this.activeLoopbackServers.delete(providerId)
        this.pendingPkceStates.delete(providerId)
      }

      // Timeout after 180 seconds
      const timeout = setTimeout(() => {
        cleanup()
        reject(new Error(`Authentication timed out waiting for ${meta.name} login.`))
      }, 180_000)

      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo
        const port = address.port
        this.activeLoopbackServers.set(providerId, server)

        const redirectUri = `http://127.0.0.1:${port}/callback`
        const authUrl = new URL(meta.authUrl)
        authUrl.searchParams.set('client_id', clientId)
        authUrl.searchParams.set('redirect_uri', redirectUri)
        authUrl.searchParams.set('response_type', 'code')
        authUrl.searchParams.set('scope', meta.scopes.join(' '))
        authUrl.searchParams.set('state', state)
        authUrl.searchParams.set('code_challenge', challenge)
        authUrl.searchParams.set('code_challenge_method', 'S256')

        void shell.openExternal(authUrl.toString())
      })

      server.on('error', (err) => {
        clearTimeout(timeout)
        cleanup()
        reject(err)
      })
    })
  }

  async disconnect(providerId: string): Promise<AuthState> {
    await this.init()
    this.sessions.delete(providerId)
    await this.persist()
    return this.getStatus()
  }

  async getDecryptedToken(providerId: string): Promise<string | null> {
    await this.init()
    const session = this.sessions.get(providerId)
    if (!session) return null
    try {
      return this.decrypt(session.encryptedToken)
    } catch {
      // Fail closed: never return a base64-decoded fallback, and drop a
      // session whose token cannot be decrypted (e.g. legacy plaintext from
      // before the fix, or a keychain change). The user must sign in again.
      return null
    }
  }

  /** Test-only accessors; kept narrow and not exposed via IPC. */
  _testEncrypt(value: string): string {
    return this.encrypt(value)
  }

  _testDecrypt(value: string): string {
    return this.decrypt(value)
  }

  _testClientSecret(providerId: string): string | undefined {
    return this.clientSecrets.get(providerId)
  }
}

export const impulseSecureAuth = new ImpulseSecureAuthManager()
