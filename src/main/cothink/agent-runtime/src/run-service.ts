/**
 * RunService: the application-facing facade over the coordinator, recovery,
 * capsules, indexer, and policy stores. This is the single composition point
 * the desktop main process (and the test harness) wires up.
 */

import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import {
  AttentionPolicySchema,
  contentHashOfUtf8,
  nowIso,
  toCoWorkError,
  type ApprovalRecord,
  type ModelConfig,
  type RunEventEnvelope,
  type RunStatus,
} from "@co-think/contracts";
import {
  ApprovalBroker,
  MemoryCapabilityLedger,
  PolicyEngine,
  DEFAULT_APPROVAL_POLICY_SETTINGS,
  type ApprovalPolicySettings,
  type GrantStore,
} from "@co-think/policy";
import {
  openAndMigrate,
  reconcileStartup,
  CoordinatorLock,
  SqliteApprovalStore,
  SqliteEventStore,
  SqliteGrantStore,
  SqliteSkillStore,
  WorkspaceIndexer,
  ActionIntentRepository,
  ArtifactRepository,
  ArtifactVerificationRepository,
  InvocationRepository,
  PlanVersionRepository,
  ProvenanceRepository,
  RecoveryCardRepository,
  RunRepository,
  SettingsRepository,
  UsageRepository,
  GoalRepository,
  OpportunityRepository,
  AttentionRepository,
  ClaimRepository,
  CommitmentRepository,
  CommitmentEvidenceRepository,
  CommitmentDependencyRepository,
  CommitmentRevisionRepository,
  DriftSignalRepository,
  NotificationDecisionRepository,
  PlaybookRepository,
  RoutineRepository,
  BriefingRepository,
  ConnectorRepository,
  ConnectorSyncStateRepository,
  HandoffRepository,
  type OpenDatabaseOptions,
  type ReconciliationSummary,
  type LocalWriteReconciler,
  type SqliteDatabase,
} from "@co-think/storage";
import { ProviderGateway, InMemorySecretsResolver, type SecretsResolver } from "@co-think/providers";
import { loadBuiltinSkills, SkillRegistry } from "@co-think/skills";
import { GoalRadar, NotificationRecorder, ReceptivityLearner } from "@co-think/proactivity";
import { ContextVault } from "@co-think/knowledge";
import { CommitmentService } from "@co-think/commitments";
import { ConnectorService } from "@co-think/connectors";
import { PlaybookService } from "@co-think/playbooks";
import { BriefingComposer, OperationalReportBuilder, TrendBuilder } from "@co-think/reporting";
import { HandoffService, HandoffLifecycle } from "@co-think/selfimpulse";
import { RunCoordinator } from "./coordinator.js";
import { CapsuleService } from "./capsule-service.js";
import { WorkspaceService } from "./workspace-service.js";

export interface EngineOptions {
  readonly dbOptions: OpenDatabaseOptions;
  readonly appVersion: string;
  readonly modelConfig: () => ModelConfig;
  readonly secrets?: SecretsResolver;
  readonly approvalSettings?: ApprovalPolicySettings;
  readonly onEvent?: (envelope: RunEventEnvelope) => void;
  /** Where SelfImpulse reads handoff capsules. Defaults beside the database. */
  readonly handoffDir?: string;
}

export interface Engine {
  readonly db: SqliteDatabase;
  readonly events: SqliteEventStore;
  readonly runs: RunRepository;
  readonly plans: PlanVersionRepository;
  readonly actions: ActionIntentRepository;
  readonly invocations: InvocationRepository;
  readonly artifacts: ArtifactRepository;
  readonly provenance: ProvenanceRepository;
  readonly verifications: ArtifactVerificationRepository;
  readonly usage: UsageRepository;
  readonly cards: RecoveryCardRepository;
  readonly settings: SettingsRepository;
  readonly grants: GrantStore;
  readonly capabilities: MemoryCapabilityLedger;
  readonly approvals: SqliteApprovalStore;
  readonly approvalBroker: ApprovalBroker;
  readonly policyEngine: PolicyEngine;
  readonly gateway: ProviderGateway;
  readonly skills: SkillRegistry;
  readonly coordinator: RunCoordinator;
  readonly capsules: CapsuleService;
  readonly indexer: WorkspaceIndexer;
  readonly lock: CoordinatorLock;
  readonly approvalSettings: ApprovalPolicySettings;
  readonly goals: GoalRepository;
  readonly opportunities: OpportunityRepository;
  readonly attentionRecords: AttentionRepository;
  readonly claims: ClaimRepository;
  readonly commitmentRecords: CommitmentRepository;
  readonly playbookRecords: PlaybookRepository;
  readonly routineRecords: RoutineRepository;
  readonly briefings: BriefingRepository;
  readonly connectorRecords: ConnectorRepository;
  readonly handoffs: HandoffRepository;
  readonly radar: GoalRadar;
  readonly vault: ContextVault;
  readonly commitmentService: CommitmentService;
  readonly connectorService: ConnectorService;
  readonly playbookService: PlaybookService;
  readonly briefingComposer: BriefingComposer;
  readonly operationalReports: OperationalReportBuilder;
  readonly handoffService: HandoffService;
  readonly handoffLifecycle: HandoffLifecycle;
  readonly workspace: WorkspaceService;
}

/** Compose the whole engine around one SQLite database. */
export function buildEngine(options: EngineOptions): Engine {
  const db = openAndMigrate(options.dbOptions, nowIso());
  const events = new SqliteEventStore(db);
  const runs = new RunRepository(db);
  const plans = new PlanVersionRepository(db);
  const actions = new ActionIntentRepository(db);
  const invocations = new InvocationRepository(db);
  const artifacts = new ArtifactRepository(db);
  const provenance = new ProvenanceRepository(db);
  const verifications = new ArtifactVerificationRepository(db);
  const usage = new UsageRepository(db);
  const cards = new RecoveryCardRepository(db);
  const settings = new SettingsRepository(db);
  const skillStore = new SqliteSkillStore(db);

  const grants = new SqliteGrantStore(db);
  const capabilities = new MemoryCapabilityLedger();
  const approvals = new SqliteApprovalStore(db);
  const approvalSettings = options.approvalSettings ?? DEFAULT_APPROVAL_POLICY_SETTINGS;
  const approvalBroker = new ApprovalBroker(approvals, 3);
  const policyEngine = new PolicyEngine({
    grants,
    capabilities,
    settings: approvalSettings,
    networkFetchAllowed: settings.get("networkFetchAllowed") === true,
    mcpAllowed: settings.get("mcpAllowed") === true,
  });

  const secrets = options.secrets ?? new InMemorySecretsResolver();
  const gateway = new ProviderGateway({ secrets });
  const builtinSkills = loadBuiltinSkills();
  const skills = builtinSkills.registry;
  // Persist skill metadata so provenance can reference exact versions.
  for (const descriptor of skills.listDescriptors()) {
    skillStore.upsert(descriptor);
  }

  const coordinator = new RunCoordinator({
    events,
    runs,
    plans,
    actions,
    invocations,
    artifacts,
    provenance,
    verifications,
    usage,
    cards,
    settings,
    grants,
    capabilities,
    gateway,
    skills,
    policyEngine,
    approvalBroker,
    approvalSettings,
    modelConfig: options.modelConfig,
    onEvent: options.onEvent,
    appVersion: options.appVersion,
  });

  const capsules = new CapsuleService({
    runs,
    events,
    plans,
    artifacts,
    appVersion: options.appVersion,
  });
  const indexer = new WorkspaceIndexer(db);
  const lock = new CoordinatorLock(db, `inst-${crypto.randomUUID()}`);

  const goals = new GoalRepository(db);
  const opportunities = new OpportunityRepository(db);
  const attentionRecords = new AttentionRepository(db);
  const claims = new ClaimRepository(db);
  const commitmentRecords = new CommitmentRepository(db);
  const commitmentEvidence = new CommitmentEvidenceRepository(db);
  const commitmentDependencies = new CommitmentDependencyRepository(db);
  const commitmentRevisions = new CommitmentRevisionRepository(db);
  const driftSignals = new DriftSignalRepository(db);
  const notificationDecisions = new NotificationDecisionRepository(db);
  const notificationRecorder = new NotificationRecorder({
    decisions: notificationDecisions,
    policyVersion: "policy-v1",
  });
  const learner = new ReceptivityLearner({ attention: attentionRecords });
  const playbookRecords = new PlaybookRepository(db);
  const routineRecords = new RoutineRepository(db);
  const briefings = new BriefingRepository(db);
  const connectorRecords = new ConnectorRepository(db);
  const connectorSyncStates = new ConnectorSyncStateRepository(db);
  const handoffs = new HandoffRepository(db);

  const radar = new GoalRadar({
    goals,
    opportunities,
    attention: attentionRecords,
    policy: AttentionPolicySchema.parse({}),
  });
  const vault = new ContextVault({ repository: claims });
  const commitmentService = new CommitmentService({
    commitments: commitmentRecords,
    evidence: commitmentEvidence,
    dependencies: commitmentDependencies,
    revisions: commitmentRevisions,
    signals: driftSignals,
  });
  const connectorService = new ConnectorService({ repository: connectorRecords, syncStates: connectorSyncStates });
  const playbookService = new PlaybookService(playbookRecords, routineRecords);
  playbookService.seedBuiltins(nowIso());
  const briefingComposer = new BriefingComposer({
    goals,
    opportunities,
    commitments: commitmentRecords,
    runs,
    briefings,
  });
  const operationalReports = new OperationalReportBuilder(db);
  const trendReports = new TrendBuilder(db);
  const handoffDir =
    options.handoffDir ??
    (options.dbOptions.path === ":memory:"
      ? nodePath.join(nodeOs.tmpdir(), "co-think-handoffs")
      : nodePath.join(nodePath.dirname(options.dbOptions.path), "handoffs"));
  const handoffService = new HandoffService({ repository: handoffs, outputDir: handoffDir });
  const handoffLifecycle = new HandoffLifecycle({ repository: handoffs, outputDir: handoffDir });
  const workspace = new WorkspaceService({
    goals,
    opportunities,
    attention: attentionRecords,
    claims,
    commitments: commitmentRecords,
    playbooks: playbookRecords,
    routines: routineRecords,
    briefings,
    connectors: connectorRecords,
    handoffs,
    runs,
    artifacts,
    grants,
    approvals: approvalBroker,
    coordinator,
    radar,
    vault,
    commitmentService,
    connectorService,
    playbookService,
    briefingComposer,
    reports: operationalReports,
    trends: trendReports,
    handoffService,
    driftSignals,
    notificationRecorder,
    learner,
  });

  return {
    db,
    events,
    runs,
    plans,
    actions,
    invocations,
    artifacts,
    provenance,
    verifications,
    usage,
    cards,
    settings,
    grants,
    capabilities,
    approvals,
    approvalBroker,
    policyEngine,
    gateway,
    skills,
    coordinator,
    capsules,
    indexer,
    lock,
    approvalSettings,
    goals,
    opportunities,
    attentionRecords,
    claims,
    commitmentRecords,
    playbookRecords,
    routineRecords,
    briefings,
    connectorRecords,
    handoffs,
    radar,
    vault,
    commitmentService,
    connectorService,
    playbookService,
    briefingComposer,
    operationalReports,
    handoffService,
    handoffLifecycle,
    workspace,
  };
}

/**
 * Startup sequence: acquire the coordinator lock, reconcile interrupted
 * work. Refuses to run when another instance holds the lock (throws).
 */
export function startupEngine(engine: Engine): ReconciliationSummary {
  engine.lock.acquire(nowIso());
  return reconcileStartup(
    {
      db: engine.db,
      events: engine.events,
      runs: engine.runs,
      actions: engine.actions,
      invocations: engine.invocations,
      cards: engine.cards,
      approvals: engine.approvals,
      localReconciler: new HashComparingReconciler(),
    },
    nowIso(),
  );
}

export function shutdownEngine(engine: Engine): void {
  engine.lock.release();
  engine.db.close();
}

/**
 * Local write reconciliation (blueprint §15.2): for an interrupted local
 * file action, compare the target's CURRENT content hash against the
 * intended snapshot recorded in the action args.
 */
export class HashComparingReconciler implements LocalWriteReconciler {
  classify(toolId: string, argsJson: string): "original" | "intended" | "conflict" | "missing" {
    try {
      const args = JSON.parse(argsJson) as Record<string, unknown>;
      const path = args.path ?? args.fromPath;
      if (typeof path !== "string") {
        return "conflict";
      }
      const exists = nodeFs.existsSync(path);
      if (toolId === "fs.delete") {
        return exists ? "original" : "intended";
      }
      if (!exists) {
        return "missing";
      }
      const stat = nodeFs.statSync(path);
      if (!stat.isFile()) {
        return "conflict";
      }
      const content = nodeFs.readFileSync(path, "utf8");
      const hash = contentHashOfUtf8(content);
      if (toolId === "fs.edit" || toolId === "fs.create") {
        const intendedContent = args.content;
        if (typeof intendedContent === "string" && hash === contentHashOfUtf8(intendedContent)) {
          return "intended";
        }
        return "conflict";
      }
      if (toolId === "fs.move") {
        const toPath = args.toPath;
        if (typeof toPath === "string" && nodeFs.existsSync(toPath)) {
          return "intended";
        }
        return "conflict";
      }
      return "conflict";
    } catch {
      return "conflict";
    }
  }
}

export function pendingApprovals(engine: Engine): readonly ApprovalRecord[] {
  return engine.approvalBroker.pending(nowIso());
}

export function runStatusOf(engine: Engine, runId: string): RunStatus | null {
  return engine.runs.get(runId)?.status ?? null;
}

export function safeInvoke<T>(fn: () => T): { ok: true; value: T } | { ok: false; error: { code: string; message: string; retryable: boolean } } {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    const coError = toCoWorkError(error, "common/internal");
    return { ok: false, error: { code: coError.code, message: coError.userSafeMessage, retryable: coError.retryable } };
  }
}
