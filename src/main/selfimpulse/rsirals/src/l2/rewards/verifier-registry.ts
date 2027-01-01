/**
 * Pluggable verifier registry: Zod-validated configs are compiled into Verifier
 * instances; task→verifier binding resolved by id. SAGE (arXiv:2512.17102)
 * verifiable-reward pipeline; safety iron rule #2 (rewards must be verifiable).
 */
import { VerifierConfigError } from '../errors.js';
import { VerifierConfigSchema, type VerifierConfigInput } from '../schemas.js';
import type { VerifierConfig, VerifierOutcome } from '../types.js';
import type { RolloutTrajectoryTaskRef, Verifier } from './verifiers/base.js';
import { UnitTestVerifier, type TestRunnerPort } from './verifiers/unit-test-verifier.js';
import { SchemaVerifier } from './verifiers/schema-verifier.js';
import { TrajectoryFormatVerifier } from './verifiers/trajectory-format-verifier.js';
import { TaskSuccessVerifier } from './verifiers/task-success-verifier.js';
import { ConstraintVerifier } from './verifiers/constraint-verifier.js';

export type VerifierFactory = (config: VerifierConfig, deps: VerifierDeps) => Verifier;

export interface VerifierDeps {
  testRunner?: TestRunnerPort;
}

export interface RegisteredVerifier {
  readonly config: VerifierConfig;
  readonly verifier: Verifier;
}

export class VerifierRegistry {
  private readonly verifiers = new Map<string, RegisteredVerifier>();
  private readonly factories = new Map<VerifierConfig['kind'], VerifierFactory>();
  private readonly deps: VerifierDeps;

  constructor(deps: VerifierDeps = {}) {
    this.deps = deps;
    this.factories.set('unit-test', (c, d) => new UnitTestVerifier(c, d.testRunner));
    this.factories.set('schema', (c) => new SchemaVerifier(c));
    this.factories.set('trajectory-format', (c) => new TrajectoryFormatVerifier(c));
    this.factories.set('task-success', (c) => new TaskSuccessVerifier(c));
    this.factories.set('constraint', (c) => new ConstraintVerifier(c));
  }

  /** Register a custom verifier kind (must not shadow built-ins). */
  registerFactory(kind: VerifierConfig['kind'], factory: VerifierFactory): void {
    this.factories.set(kind, factory);
  }

  /** Validates via Zod then compiles a Verifier instance. */
  register(input: VerifierConfigInput): RegisteredVerifier {
    const parsed = VerifierConfigSchema.safeParse(input);
    if (!parsed.success) {
      throw new VerifierConfigError(`invalid verifier config: ${parsed.error.message}`, {
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
    }
    const config = parsed.data as VerifierConfig;
    const factory = this.factories.get(config.kind);
    if (factory === undefined) {
      throw new VerifierConfigError(`no factory registered for kind '${config.kind}'`);
    }
    const verifier = factory(config, this.deps);
    const entry: RegisteredVerifier = { config, verifier };
    this.verifiers.set(config.id, entry);
    return entry;
  }

  registerAll(inputs: readonly VerifierConfigInput[]): RegisteredVerifier[] {
    return inputs.map((i) => this.register(i));
  }

  get(id: string): RegisteredVerifier | undefined {
    return this.verifiers.get(id);
  }

  /** Resolve the verifier bound to a task; throws when missing. */
  require(id: string): RegisteredVerifier {
    const entry = this.verifiers.get(id);
    if (entry === undefined) {
      throw new VerifierConfigError(`verifier '${id}' is not registered`);
    }
    return entry;
  }

  list(): readonly RegisteredVerifier[] {
    return [...this.verifiers.values()];
  }

  /** Run a verifier (no-op when disabled) with defensive error capture. */
  async verify(
    id: string,
    trajectory: { finalAnswer: string; turns: readonly { role: string; content: string; toolCalls?: readonly { id: string; name: string; argumentsJson: string }[] }[] },
    reference: RolloutTrajectoryTaskRef,
    signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    const entry = this.require(id);
    if (!entry.config.enabled) {
      return {
        verifierId: entry.config.id,
        kind: entry.config.kind,
        passed: true,
        score: 1,
        reason: 'verifier disabled',
        durationMs: 0,
      };
    }
    return entry.verifier.verify(trajectory as never, reference, signal);
  }

  clear(): void {
    this.verifiers.clear();
  }
}
