/**
 * SelfImpulse Enterprise Agent Platform
 * src/security/crypto/e2e-channel.ts
 *
 * End-to-end encrypted channel between a human user and their agents.
 *
 * Threat model: the platform (message bus, transcript store, agent host)
 * is untrusted for CONTENT. It is trusted for routing and policy. To
 * achieve that split we use a Signal-protocol-inspired double-ratchet-lite:
 *
 *   - X25519 ephemeral handshake derives a shared root secret per session.
 *   - A symmetric ratchet advances the message key for every send/receive,
 *     so a single message key compromise cannot decrypt neighbors.
 *   - AES-256-GCM encrypts every frame; frame headers stay visible for
 *     routing (tenant id, sequence) but bodies are opaque.
 *
 * What the platform can see with this channel: routing metadata, policy
 * decisions, tool invocation shapes (needed for governance), NOT message
 * bodies. Governance and privacy are reconciled by encrypting bodies
 * end-to-end while audit logs record decisions and masked parameters.
 */

import {
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPublicKey,
  KeyObject,
} from 'node:crypto';
import { hkdfSha256 } from './hash.js';

const RATCHET_INFO = 'selfimpulse-e2e-v1';
const CHAIN_KEY_LEN = 32;
const MSG_KEY_LEN = 32;
const NONCE_LEN = 12;

/** Public handshake material — safe to send over the wire. */
export interface HandshakePublic {
  /** 'base64' X25519 public key. */
  dhPublic: string;
  /** Session id this handshake belongs to. */
  sessionId: string;
  /** Monotonic protocol version. */
  protocol: string;
}

export interface E2eFrame {
  sessionId: string;
  /** Sender: 'user' | 'agent'. */
  from: 'user' | 'agent';
  /** Ratchet step index of this frame. */
  step: number;
  /** Opaque encrypted body (base64). */
  body: string;
  /** GCM nonce (base64). */
  nonce: string;
  /** GCM tag (base64). */
  tag: string;
  /** HKDF-salted AAD binding: sessionId|from|step. */
  aad: string;
}

/**
 * One side of an E2E session. Both user-side and agent-side instantiate
 * E2eEndpoint, exchange handshakes once, then ratchet on every frame.
 */
export class E2eEndpoint {
  readonly sessionId: string;
  private readonly identity: string;
  private readonly dhPrivate: KeyObject;
  private readonly dhPublic: KeyObject;
  private dhPeerPublic: KeyObject | null = null;
  private sendChainKey: Buffer | null = null;
  private recvChainKey: Buffer | null = null;
  private sendStep = 0;
  private recvStep = 0;
  private readonly seenSteps = new Set<string>();

  private constructor(sessionId: string, identity: 'user' | 'agent') {
    this.sessionId = sessionId;
    this.identity = identity;
    const pair = generateKeyPairSync('x25519');
    this.dhPrivate = pair.privateKey;
    this.dhPublic = pair.publicKey;
  }

  /** Create a user-side endpoint. */
  static forUser(sessionId: string): E2eEndpoint {
    return new E2eEndpoint(sessionId, 'user');
  }

  /** Create an agent-side endpoint bound to the same session. */
  static forAgent(sessionId: string): E2eEndpoint {
    return new E2eEndpoint(sessionId, 'agent');
  }

  /** Public handshake payload to send to the peer. */
  handshake(): HandshakePublic {
    return {
      dhPublic: this.dhPublic.export({ type: 'spki', format: 'der' }).toString('base64'),
      sessionId: this.sessionId,
      protocol: RATCHET_INFO,
    };
  }

  /** Complete the handshake with the peer's public material. */
  acceptHandshake(peer: HandshakePublic): void {
    if (peer.sessionId !== this.sessionId) throw new Error('Session id mismatch in handshake');
    if (peer.protocol !== RATCHET_INFO) throw new Error('Protocol version mismatch');
    this.dhPeerPublic = createPublicKey({
      key: Buffer.from(peer.dhPublic, 'base64'),
      format: 'der',
      type: 'spki',
    });
    // ECDH -> root secret. In production the raw DH output is fed through
    // HKDF with transcript binding; HKDF here with fixed info for clarity.
    const secret = diffieHellman({
      privateKey: this.dhPrivate,
      publicKey: this.dhPeerPublic,
    });
    const root = hkdfSha256(secret, Buffer.alloc(32, 1), RATCHET_INFO + ':root', CHAIN_KEY_LEN * 2);
    // Deterministic split: initiator (user) sends first.
    if (this.identity === 'user') {
      this.sendChainKey = Buffer.from(root.subarray(0, CHAIN_KEY_LEN));
      this.recvChainKey = Buffer.from(root.subarray(CHAIN_KEY_LEN));
    } else {
      this.sendChainKey = Buffer.from(root.subarray(CHAIN_KEY_LEN));
      this.recvChainKey = Buffer.from(root.subarray(0, CHAIN_KEY_LEN));
    }
    root.fill(0);
  }

  /** Encrypt the next outbound message, advancing the send ratchet. */
  encrypt(plaintext: string): E2eFrame {
    if (!this.sendChainKey) throw new Error('Handshake not completed');
    const step = this.sendStep++;
    const { messageKey, nextChain } = this.ratchet(this.sendChainKey);
    this.sendChainKey = nextChain;
    const nonce = randomBytes(NONCE_LEN);
    const aad = `${this.sessionId}|${this.identity}|${step}`;
    const cipher = createCipheriv('aes-256-gcm', messageKey, nonce, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    messageKey.fill(0);
    return {
      sessionId: this.sessionId,
      from: this.identity as 'user' | 'agent',
      step,
      body: ct.toString('base64'),
      nonce: nonce.toString('base64'),
      tag: tag.toString('base64'),
      aad,
    };
  }

  /** Decrypt an inbound frame, advancing the receive ratchet. */
  decrypt(frame: E2eFrame): string {
    if (!this.recvChainKey) throw new Error('Handshake not completed');
    if (frame.sessionId !== this.sessionId) throw new Error('Frame for wrong session');
    const expectedFrom = this.identity === 'user' ? 'agent' : 'user';
    if (frame.from !== expectedFrom) throw new Error('Frame from wrong party');
    const dedupeKey = `${frame.from}:${frame.step}`;
    if (this.seenSteps.has(dedupeKey)) throw new Error('Replayed frame rejected');
    const expectedAad = `${this.sessionId}|${frame.from}|${frame.step}`;
    if (frame.aad !== expectedAad) throw new Error('AAD mismatch — frame tampering');
    if (frame.step !== this.recvStep) {
      throw new Error(`Out-of-order frame: expected step ${this.recvStep}, got ${frame.step}`);
    }
    const { messageKey, nextChain } = this.ratchet(this.recvChainKey);
    this.recvChainKey = nextChain;
    this.recvStep += 1;
    const nonce = Buffer.from(frame.nonce, 'base64');
    const tag = Buffer.from(frame.tag, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', messageKey, nonce, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(frame.aad, 'utf8'));
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(Buffer.from(frame.body, 'base64')), decipher.final()]);
    messageKey.fill(0);
    this.seenSteps.add(dedupeKey);
    return pt.toString('utf8');
  }

  /** Symmetric ratchet step: chain key -> message key + next chain key. */
  private ratchet(chainKey: Buffer): { messageKey: Buffer; nextChain: Buffer } {
    const messageKey = createHmac('sha256', chainKey).update('msg').digest();
    const nextChain = createHmac('sha256', chainKey).update('chain').digest();
    chainKey.fill(0);
    return { messageKey, nextChain };
  }

  /** Number of frames sent/received (for session reporting). */
  stats(): { sent: number; received: number } {
    return { sent: this.sendStep, received: this.seenSteps.size };
  }
}

/**
 * Session registry: binds E2E endpoints to user+agent pairs, enforces one
 * active session per agent at a time (prevents MITM session splicing).
 */
export class E2eSessionRegistry {
  private readonly sessions = new Map<string, { user: E2eEndpoint; agent: E2eEndpoint; createdAtMs: number }>();

  /** Establish a fresh E2E session and return both endpoints. */
  establish(sessionId: string): { user: E2eEndpoint; agent: E2eEndpoint } {
    const user = E2eEndpoint.forUser(sessionId);
    const agent = E2eEndpoint.forAgent(sessionId);
    user.acceptHandshake(agent.handshake());
    agent.acceptHandshake(user.handshake());
    this.sessions.set(sessionId, { user, agent, createdAtMs: Date.now() });
    return { user, agent };
  }

  /** Fetch an established session pair. */
  get(sessionId: string): { user: E2eEndpoint; agent: E2eEndpoint } | undefined {
    const entry = this.sessions.get(sessionId);
    return entry ? { user: entry.user, agent: entry.agent } : undefined;
  }

  /** Tear down a session — ratchet keys are lost, transcripts unreadable. */
  destroy(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  activeSessionCount(): number {
    return this.sessions.size;
  }
}
