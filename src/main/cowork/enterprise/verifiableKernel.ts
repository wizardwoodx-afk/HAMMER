import crypto from 'node:crypto'
import { stableStringify } from '@shared/contracts'
import type { ToolAttestedProof } from './types'

/**
 * Canonical digest of an attested payload. `JSON.stringify(value, keys)` is
 * NOT a canonical form: the second argument is a property allowlist applied
 * at every nesting level, so nested fields whose names are not top-level keys
 * are silently dropped (two different payloads hashed the same). Key-sorted
 * stable stringification covers the whole value.
 */
function payloadDigest(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(stableStringify(payload) ?? 'null').digest('hex')
}

export class VerifiableKernel {
  private secretKey: string;
  private attestedProofs: Map<string, ToolAttestedProof> = new Map();

  constructor(secretKey?: string) {
    this.secretKey = secretKey || crypto.randomBytes(32).toString('hex');
  }

  public attestToolExecution(
    toolName: string,
    inputPayload: Record<string, unknown>,
    outputPayload: Record<string, unknown>
  ): ToolAttestedProof {
    const proofId = `proof_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const timestamp = Date.now();

    const inputDigest = payloadDigest(inputPayload);

    const outputDigest = payloadDigest(outputPayload);

    const signaturePayload = `${proofId}:${toolName}:${inputDigest}:${outputDigest}:${timestamp}`;
    const attestationSignature = crypto
      .createHmac('sha256', this.secretKey)
      .update(signaturePayload)
      .digest('hex');

    const proof: ToolAttestedProof = {
      proofId,
      toolName,
      inputDigest,
      outputDigest,
      timestamp,
      attestationSignature,
      verified: true
    };

    this.attestedProofs.set(proofId, proof);
    return proof;
  }

  public verifyProof(proof: ToolAttestedProof): boolean {
    const signaturePayload = `${proof.proofId}:${proof.toolName}:${proof.inputDigest}:${proof.outputDigest}:${proof.timestamp}`;
    const expected = crypto
      .createHmac('sha256', this.secretKey)
      .update(signaturePayload)
      .digest();

    const provided = /^[0-9a-f]+$/i.test(proof.attestationSignature)
      ? Buffer.from(proof.attestationSignature, 'hex')
      : Buffer.alloc(0);
    return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
  }

  public listProofs(): ToolAttestedProof[] {
    return Array.from(this.attestedProofs.values());
  }

  public getProof(proofId: string): ToolAttestedProof | undefined {
    return this.attestedProofs.get(proofId);
  }
}
