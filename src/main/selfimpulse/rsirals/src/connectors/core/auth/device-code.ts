/**
 * Device-code authorization flow (RFC 8628) for personal connectors on
 * devices without a good browser (CLI, IoT, TV-style apps). Polls the token
 * endpoint at the mandated interval, honors `slow_down` (+5s), stops on
 * `authorization_pending` expiry, and stays behind the `DeviceCodeClient`
 * HTTP port for offline tests.
 */
import { ConnectorAuthExpiredError, ConnectorAuthFailedError } from '../errors/index.js';
import type { DeviceCodeResponse, TokenBundle } from '../schemas/auth.js';
import { DeviceCodeResponseSchema } from '../schemas/auth.js';
import { toTokenBundle } from './oauth2.js';

/** HTTP port for the device endpoints (injected by infra / mock-kit). */
export interface DeviceCodeClient {
  /** POST the device-authorization request. */
  start(input: { clientId: string; scopes: readonly string[] }): Promise<unknown>;
  /** Poll the token endpoint once; returns the raw JSON payload. */
  poll(input: { clientId: string; deviceCode: string }): Promise<unknown>;
}

/** Clock + sleep port (core Clock satisfies this). */
export interface FlowClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Device-flow configuration. */
export interface DeviceCodeConfig {
  platformId: string;
  clientId: string;
  scopes: readonly string[];
  /** Hard overall cap on polling (default 15 min). */
  totalTimeoutMs?: number;
}

/** Started device-flow handle. */
export interface DeviceFlowHandle {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresAt: number;
  /** Effective initial poll interval (ms). */
  intervalMs: number;
}

/**
 * DeviceCodeFlow — starts a flow, presents the user code, then polls until
 * the user approves (token), denies, or the flow expires. Cancellable via
 * AbortSignal.
 */
export class DeviceCodeFlow {
  private current: DeviceFlowHandle | null = null;

  constructor(
    private readonly config: DeviceCodeConfig,
    private readonly client: DeviceCodeClient,
    private readonly clock: FlowClock,
  ) {}

  /** Start the flow and return the handle to display to the user. */
  async start(): Promise<DeviceFlowHandle> {
    const raw = await this.client.start({ clientId: this.config.clientId, scopes: this.config.scopes });
    const parsed = DeviceCodeResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ConnectorAuthFailedError(
        `device-code response malformed for '${this.config.platformId}'`,
        this.config.platformId,
        'malformed_device_response',
        { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      );
    }
    const res: DeviceCodeResponse = parsed.data;
    const handle: DeviceFlowHandle = {
      deviceCode: res.device_code,
      userCode: res.user_code,
      verificationUri: res.verification_uri,
      verificationUriComplete: res.verification_uri_complete,
      expiresAt: this.clock.now() + res.expires_in * 1000,
      intervalMs: Math.max(1, res.interval) * 1000,
    };
    this.current = handle;
    return handle;
  }

  /** The in-flight handle (null before start / after completion). */
  handle(): DeviceFlowHandle | null {
    return this.current;
  }

  /**
   * Poll until resolution. Resolves with the token bundle on approval;
   * rejects with ConnectorAuthFailedError on `access_denied` / `expired_token`,
   * ConnectorAuthExpiredError on overall timeout. AbortSignal cancels.
   */
  async pollForToken(signal?: AbortSignal): Promise<TokenBundle> {
    if (!this.current) {
      throw new ConnectorAuthFailedError('device flow not started', this.config.platformId, 'no_flow');
    }
    const totalTimeoutMs = this.config.totalTimeoutMs ?? 15 * 60 * 1000;
    const deadline = Math.min(this.current.expiresAt, this.clock.now() + totalTimeoutMs);
    let interval = this.current.intervalMs;
    for (;;) {
      if (signal?.aborted) {
        throw new ConnectorAuthFailedError('device flow aborted', this.config.platformId, 'aborted');
      }
      await this.clock.sleep(interval, signal);
      if (this.clock.now() > deadline) {
        throw new ConnectorAuthExpiredError('device code expired', this.config.platformId);
      }
      const payload = await this.client.poll({ clientId: this.config.clientId, deviceCode: this.current.deviceCode });
      const err = payload as { error?: string; error_description?: string };
      if (typeof err.error === 'string') {
        switch (err.error) {
          case 'authorization_pending':
            continue;
          case 'slow_down':
            // RFC 8628 §3.5: increase interval by 5 seconds
            interval += 5000;
            continue;
          case 'access_denied':
            this.current = null;
            throw new ConnectorAuthFailedError('user denied the device authorization', this.config.platformId, 'access_denied');
          case 'expired_token':
            this.current = null;
            throw new ConnectorAuthExpiredError('device code expired', this.config.platformId);
          default:
            this.current = null;
            throw new ConnectorAuthFailedError(
              `device flow error: ${err.error}${err.error_description ? ` (${err.error_description})` : ''}`,
              this.config.platformId,
              err.error,
            );
        }
      }
      const bundle = toTokenBundle(payload, this.clock.now(), this.config.scopes);
      this.current = null;
      return bundle;
    }
  }
}
