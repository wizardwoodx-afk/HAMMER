/**
 * Vault Systems - the wiring that gives the encrypted vaults a real home.
 *
 * Two vault mechanisms live in this layer:
 *
 * - the conversation transcript vault (`chatVault.ts` `TranscriptVault`),
 *   an append-only log of already end-to-end sealed frames plus a sealed
 *   metadata index;
 * - the file vault (`fileVault.ts` `FileVault`), sealed records, sealed tree
 *   manifests, the consent-gated quarantine and the upload policy engine.
 *
 * Both need a 32-byte vault key from the host key hierarchy and a directory
 * under the profile. This module supplies them lazily:
 *
 * - `ciphercore.KeyManager` owns the key hierarchy under `<profile>/key-hierarchy`
 *   (master envelope + DEK ring, keychain factor through the OS safe storage).
 *   The manager's public surface does not hand out the domain KEK itself, so
 *   each vault key is derived from the master through its key branch
 *   (`chainKeyFor`), stream-separated per vault: stable across restarts,
 *   zeroized when the hierarchy locks, and unrecoverable without the master.
 * - The conversation identity is a long-term X25519/Ed25519 pair that must
 *   survive restarts or the peer's safety number would change every launch.
 *   Its secret half is sealed under the `vault` domain of the same hierarchy
 *   (`KeyManager.seal`/`open`) and persisted as an envelope file.
 * - Roots resolve from `getPaths()` on first use - importing this module
 *   touches no filesystem and no Electron path.
 *
 * Every failure is a typed `VaultSystemsError`. A locked key hierarchy is
 * reported honestly (nothing is silently re-keyed or discarded), and no
 * method here returns a vault key, a chat secret or an identity secret.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import { atomicWriteFile } from '../atomic'
import { fromB64Url, fromUtf8, toB64Url, utf8, zeroize } from '../ciphercore'
import { KeyManager, type Envelope, type KeyManagerOptions } from '../ciphercore/hierarchy'
import { getPaths } from '../paths'
import {
  ConversationChannel,
  generateChatIdentity,
  identityFingerprint,
  initiateSession,
  initialMessageToJson,
  prekeyBundleFromJson,
  TranscriptVault,
  type ChatIdentity,
  type MessageDirection,
  type MessageRole,
  type TranscriptEntry
} from './chatVault'
import { FileVault } from './fileVault'

/* ── Typed errors ───────────────────────────────────────────────────────── */

export type VaultSystemsErrorCode = 'vault-systems/locked' | 'vault-systems/unknown-conversation'

/**
 * Every failure in this module. Details carry stage names and counts only -
 * never key material, plaintext or a secret.
 */
export class VaultSystemsError extends Error {
  override readonly name: string = 'VaultSystemsError'
  readonly code: VaultSystemsErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(
    code: VaultSystemsErrorCode,
    message: string,
    details: Record<string, unknown> = {},
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

export function isVaultSystemsError(value: unknown): value is VaultSystemsError {
  return value instanceof VaultSystemsError
}

/* ── Key hierarchy ─────────────────────────────────────────────────────── */

/** The keychain seam the `ciphercore` hierarchy expects (Electron safe storage). */
function osKeychain(): KeyManagerOptions['keychain'] | undefined {
  try {
    if (typeof safeStorage?.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) {
      return undefined
    }
    return {
      encrypt: (plain) => new Uint8Array(safeStorage.encryptString(Buffer.from(plain).toString('base64'))),
      decrypt: (data) => new Uint8Array(Buffer.from(safeStorage.decryptString(Buffer.from(data)), 'base64'))
    }
  } catch {
    /* An unavailable keychain is not an error here: the hierarchy reports
     * honestly that it is locked when it has no factor left. */
    return undefined
  }
}

let keyManagerInstance: KeyManager | null = null
let keyManagerReady: Promise<KeyManager> | null = null

function keyManager(): KeyManager {
  if (keyManagerInstance) return keyManagerInstance
  const keychain = osKeychain()
  keyManagerInstance = new KeyManager({
    dir: join(getPaths().root, 'key-hierarchy'),
    ...(keychain === undefined ? {} : { keychain })
  })
  return keyManagerInstance
}

function locked(reason: string, details: Record<string, unknown> = {}): VaultSystemsError {
  return new VaultSystemsError(
    'vault-systems/locked',
    `The vault key hierarchy is locked${reason ? ` (${reason})` : ''}. Unlock the OS keychain or the master passphrase, then retry - nothing was discarded.`,
    details
  )
}

/** Opens (or creates on first run) the key hierarchy; rejects typed when locked. */
async function unlockedKeyManager(): Promise<KeyManager> {
  if (!keyManagerReady) {
    const attempt = (async (): Promise<KeyManager> => {
      const manager = keyManager()
      try {
        await manager.init(true)
      } catch (error) {
        throw locked(error instanceof Error ? error.message : String(error), { stage: 'init' })
      }
      if (!manager.status().unlocked) {
        throw locked('no keychain factor is available and no master passphrase was supplied', {
          stage: 'init'
        })
      }
      return manager
    })()
    keyManagerReady = attempt
    attempt.catch(() => {
      /* A later call may succeed after the person unlocks; do not cache the
       * failure forever. */
      if (keyManagerReady === attempt) keyManagerReady = null
    })
  }
  return keyManagerReady
}

/** One vault key from the hierarchy's master-derived key branch. */
function vaultKeyFor(manager: KeyManager, stream: string): Uint8Array {
  try {
    return manager.chainKeyFor(`vault-systems/${stream}/v1`)
  } catch (error) {
    throw locked(error instanceof Error ? error.message : String(error), { stage: 'derive', stream })
  }
}

/* ── Persistent conversation identity ──────────────────────────────────── */

const CHAT_IDENTITY_AAD = utf8('vault-systems/chat-identity/v1')
/* A KeyManager scope is one path segment (kid = domain/scope/version), so the
 * scope uses a dot, not a slash. */
const CHAT_IDENTITY_SCOPE = 'vault-systems.chat-identity'

let chatIdentityInstance: ChatIdentity | null = null

interface ChatIdentityJson {
  kemPublicKey: string
  sigPublicKey: string
  kemSecretKey: string
  sigSecretKey: string
}

function chatIdentityPath(): string {
  return join(getPaths().root, 'vault-systems', 'chat-identity.envelope.json')
}

function identityToJson(identity: ChatIdentity): ChatIdentityJson {
  return {
    kemPublicKey: toB64Url(identity.public.kemPublicKey),
    sigPublicKey: toB64Url(identity.public.sigPublicKey),
    kemSecretKey: toB64Url(identity.secret.kemSecretKey),
    sigSecretKey: toB64Url(identity.secret.sigSecretKey)
  }
}

function identityFromJson(parsed: ChatIdentityJson): ChatIdentity {
  return {
    public: {
      kemPublicKey: fromB64Url(parsed.kemPublicKey),
      sigPublicKey: fromB64Url(parsed.sigPublicKey)
    },
    secret: {
      kemSecretKey: fromB64Url(parsed.kemSecretKey),
      sigSecretKey: fromB64Url(parsed.sigSecretKey)
    }
  }
}

/** JSON form of an envelope (the raw box is bytes, so it is base64url here). */
function envelopeToJson(envelope: Envelope): string {
  return JSON.stringify({ ...envelope, box: toB64Url(envelope.box) })
}

function envelopeFromJson(raw: string): Envelope {
  const parsed = JSON.parse(raw) as Record<string, unknown>
  if (
    typeof parsed.kid !== 'string' ||
    typeof parsed.box !== 'string' ||
    typeof parsed.v !== 'number' ||
    typeof parsed.aadVersion !== 'number' ||
    (parsed.aead !== 'xchacha20-poly1305' && parsed.aead !== 'aes-256-gcm')
  ) {
    throw locked('the stored conversation identity envelope is malformed', { stage: 'identity' })
  }
  return {
    v: parsed.v,
    aead: parsed.aead,
    kid: parsed.kid,
    box: fromB64Url(parsed.box),
    aadVersion: parsed.aadVersion
  }
}

/**
 * Loads the sealed identity or mints one and seals it under the `vault`
 * domain. Only the public halves ever leave this module.
 */
async function chatIdentity(manager: KeyManager): Promise<ChatIdentity> {
  if (chatIdentityInstance) return chatIdentityInstance
  const file = chatIdentityPath()
  let stored: string | null = null
  try {
    stored = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (stored !== null) {
    const envelope = envelopeFromJson(stored)
    let plain: Uint8Array
    try {
      plain = await manager.open(envelope, CHAT_IDENTITY_AAD)
    } catch (error) {
      throw locked(
        `the stored conversation identity could not be opened (${error instanceof Error ? error.message : String(error)})`,
        { stage: 'identity' }
      )
    }
    try {
      chatIdentityInstance = identityFromJson(JSON.parse(fromUtf8(plain)) as ChatIdentityJson)
    } catch {
      throw locked('the stored conversation identity is malformed', { stage: 'identity' })
    } finally {
      zeroize(plain)
    }
    return chatIdentityInstance
  }
  const identity = generateChatIdentity()
  const payload = utf8(JSON.stringify(identityToJson(identity)))
  try {
    const envelope = await manager.seal('vault', CHAT_IDENTITY_SCOPE, payload, CHAT_IDENTITY_AAD)
    await atomicWriteFile(file, envelopeToJson(envelope))
  } finally {
    zeroize(payload)
  }
  chatIdentityInstance = identity
  return identity
}

/* ── Vault accessors ───────────────────────────────────────────────────── */

export interface VaultSystems {
  readonly chatVault: TranscriptVault
  readonly fileVault: FileVault
}

let chatVaultInstance: TranscriptVault | null = null
let fileVaultInstance: FileVault | null = null

/** The typed accessor: both vaults, keyed from the one hierarchy. */
export async function vaultSystems(): Promise<VaultSystems> {
  const manager = await unlockedKeyManager()
  if (!chatVaultInstance) {
    chatVaultInstance = new TranscriptVault({
      vaultKey: vaultKeyFor(manager, 'chat-vault'),
      rootDir: join(getPaths().root, 'vault-systems', 'chat-vault')
    })
  }
  if (!fileVaultInstance) {
    fileVaultInstance = new FileVault({
      vaultKey: vaultKeyFor(manager, 'file-vault'),
      rootDir: join(getPaths().root, 'vault-systems', 'file-vault')
    })
  }
  return { chatVault: chatVaultInstance, fileVault: fileVaultInstance }
}

/** The conversation transcript vault alone. */
export async function chatVault(): Promise<TranscriptVault> {
  return (await vaultSystems()).chatVault
}

/** The file vault alone. */
export async function fileVault(): Promise<FileVault> {
  return (await vaultSystems()).fileVault
}

/**
 * Drops every vault key, locks both vaults and ends every live conversation.
 * The next access re-opens the hierarchy from its keychain factor (or fails
 * honestly if there is none). This is the lock-screen path, not a reset:
 * sealed records stay on disk and stay readable after unlock.
 */
export function lockVaultSystems(): void {
  for (const channel of liveConversations.values()) channel.session.dispose()
  liveConversations.clear()
  chatVaultInstance?.lock()
  fileVaultInstance?.lock()
  chatVaultInstance = null
  fileVaultInstance = null
  chatIdentityInstance = null
  keyManagerInstance?.lock()
  keyManagerInstance = null
  keyManagerReady = null
}

/* ── Live conversation registry (process-local by design) ─────────────── */

/**
 * A conversation channel holds the ratchet state in memory; the transcript
 * vault only ever stores sealed frames. The map therefore lives for the
 * process: a restart cannot decrypt old records (the ratchet destroys spent
 * message keys) - the durable path is the audit verifier.
 */
const liveConversations = new Map<string, ConversationChannel>()

export interface StartedConversation {
  readonly sessionId: string
  readonly peerFingerprint: string
  readonly safetyNumber: string
  readonly selfFingerprint: string
  /** The signed public establishment message the peer needs to accept. */
  readonly initialMessage: string
}

/** Opens an initiator conversation from a peer's published prekey bundle. */
export async function startConversation(peerBundleJson: string): Promise<StartedConversation> {
  const store = await chatVault()
  const manager = await unlockedKeyManager()
  const identity = await chatIdentity(manager)
  const bundle = prekeyBundleFromJson(peerBundleJson)
  const { session, initialMessage } = initiateSession(identity, bundle)
  liveConversations.set(session.sessionId, new ConversationChannel(session, store))
  return {
    sessionId: session.sessionId,
    peerFingerprint: session.peerFingerprint,
    safetyNumber: session.safetyNumber,
    selfFingerprint: identityFingerprint(identity.public),
    initialMessage: initialMessageToJson(initialMessage)
  }
}

function liveConversation(sessionId: string): ConversationChannel {
  const channel = liveConversations.get(sessionId)
  if (!channel) {
    throw new VaultSystemsError(
      'vault-systems/unknown-conversation',
      `No live conversation "${sessionId}" in this process. Sessions do not survive a restart - start a new one.`,
      { sessionId, live: liveConversations.size }
    )
  }
  return channel
}

export interface ConversationSendResult {
  readonly sessionId: string
  readonly seq: number
  readonly chainHash: string
  readonly prevChain: string
  readonly messages: number
}

/** Seals one message, appends it to the transcript vault, returns no plaintext. */
export async function sendConversationMessage(
  sessionId: string,
  text: string,
  role: MessageRole = 'agent'
): Promise<ConversationSendResult> {
  const channel = liveConversation(sessionId)
  const sent = await channel.sendMessage(role, text)
  return {
    sessionId,
    seq: sent.content.seq,
    chainHash: sent.chainHash,
    prevChain: sent.prevChain,
    messages: channel.history().length
  }
}

/** One decrypted entry of the live in-memory transcript view. */
export interface ConversationHistoryEntry {
  readonly direction: MessageDirection
  readonly role: MessageRole
  readonly text: string
  readonly seq: number
  readonly at: number
  readonly chainHash: string
  readonly prevChain: string
}

function historyEntry(entry: TranscriptEntry): ConversationHistoryEntry {
  return {
    direction: entry.direction,
    role: entry.content.role,
    text: entry.content.text,
    seq: entry.content.seq,
    at: entry.content.at,
    chainHash: entry.chainHash,
    prevChain: entry.prevChain
  }
}

/** The in-memory decrypted tail of one live conversation. */
export function conversationHistory(sessionId: string, limit?: number): ConversationHistoryEntry[] {
  return liveConversation(sessionId)
    .history(limit)
    .map(historyEntry)
}

export interface LiveConversationView {
  readonly sessionId: string
  readonly peerFingerprint: string
  readonly safetyNumber: string
  readonly messages: number
}

/** Metadata for every live conversation (no message text). */
export function listLiveConversations(): LiveConversationView[] {
  return [...liveConversations.values()].map((channel) => ({
    sessionId: channel.sessionId,
    peerFingerprint: channel.session.peerFingerprint,
    safetyNumber: channel.session.safetyNumber,
    messages: channel.history().length
  }))
}

/** Ends one live conversation and wipes its ratchet keys. */
export function disposeConversation(sessionId: string): boolean {
  const channel = liveConversations.get(sessionId)
  if (!channel) return false
  channel.session.dispose()
  liveConversations.delete(sessionId)
  return true
}
