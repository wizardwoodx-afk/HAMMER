import { join } from 'node:path'
import { app } from 'electron'
import type { VaultMode } from '@shared/osContracts'
import { CowShadowWorkspace, NeuroSymbolicGate, TrustedSurfaceSigner } from './cowShadow'
import { EnterpriseAuditExporter, HumanSignOffBoard, OidcWorkAuthManager, RbacNhiEnforcer } from './enterpriseGov'
import * as spiral from './metacognitiveSpiral'
import { ModeController } from './modeController'
import { CommerceMandateBroker } from './openProtocols'
import { PiiVaultProxy } from './piiVaultProxy'
import { RotatingOsLogger } from './osLogger'
import { ProvenanceHashLedger, TemporalKnowledgeGraph } from './temporalMemory'
import { Ed25519Keyring } from './vaultCrypto'
import { DeterministicWorkflowEngine } from './workflowDistiller'
import { McpSchemaPinner, SurrogateTokenBroker, TaintEgressGuard } from './zeroTrustKernel'

export interface HostOsRuntime {
  baseRoot: string
  mode: ModeController
  keyring: Ed25519Keyring
  egress: TaintEgressGuard
  piiProxy: PiiVaultProxy
  mcpPinner: McpSchemaPinner
  surrogates: SurrogateTokenBroker
  memory: TemporalKnowledgeGraph
  ledger: ProvenanceHashLedger
  cow: CowShadowWorkspace
  neuroGate: NeuroSymbolicGate
  trustedSurface: TrustedSurfaceSigner
  spiral: typeof spiral
  workflows: DeterministicWorkflowEngine
  commerce: CommerceMandateBroker
  oidc: OidcWorkAuthManager
  rbac: RbacNhiEnforcer
  auditExporter: EnterpriseAuditExporter
  humanTasks: HumanSignOffBoard
  /** Rotating runtime log; every line is secret-stripped and PII-redacted. */
  logger: RotatingOsLogger
}

let singleton: HostOsRuntime | null = null

export function createHostOs(baseRoot: string): HostOsRuntime {
  const mode = new ModeController(baseRoot)
  const keyring = new Ed25519Keyring(join(baseRoot, 'enclave'), 'host')
  const getActiveStore = () => mode.getStore(mode.getActiveVault())
  const getVaultStore = (v: VaultMode) => mode.getStore(v)
  const getGlobalStore = () => mode.getStore('personal')

  const egress = new TaintEgressGuard([], getGlobalStore)
  const piiProxy = new PiiVaultProxy()
  const mcpPinner = new McpSchemaPinner(getGlobalStore)
  const surrogates = new SurrogateTokenBroker(getActiveStore)
  const memory = new TemporalKnowledgeGraph(getVaultStore, keyring)
  const ledger = new ProvenanceHashLedger(getVaultStore, keyring)
  const cow = new CowShadowWorkspace(join(baseRoot, 'cow-shadows'), getVaultStore)
  const neuroGate = new NeuroSymbolicGate(getActiveStore)
  const trustedSurface = new TrustedSurfaceSigner(keyring, getActiveStore)
  const workflows = new DeterministicWorkflowEngine(getVaultStore)
  const commerce = new CommerceMandateBroker(50, getActiveStore)
  const oidc = new OidcWorkAuthManager(() => mode.getStore('work'))
  const rbac = new RbacNhiEnforcer()
  const auditExporter = new EnterpriseAuditExporter(getVaultStore, keyring)
  const humanTasks = new HumanSignOffBoard(getVaultStore, keyring)
  const logger = new RotatingOsLogger(join(baseRoot, 'logs'))

  return {
    baseRoot,
    mode,
    keyring,
    egress,
    piiProxy,
    mcpPinner,
    surrogates,
    memory,
    ledger,
    cow,
    neuroGate,
    trustedSurface,
    spiral,
    workflows,
    commerce,
    oidc,
    rbac,
    auditExporter,
    humanTasks,
    logger,
  }
}

export function getHostOs(): HostOsRuntime {
  if (!singleton) {
    let baseRoot: string
    try {
      baseRoot = app.getPath('userData')
    } catch {
      baseRoot = join(process.cwd(), 'data')
    }
    singleton = createHostOs(baseRoot)
  }
  return singleton
}

export function shutdownHostOs(): void {
  if (!singleton) return
  singleton.logger.log('info', 'host.shutdown')
  singleton.mode.closeAll()
  singleton = null
}

export function switchHostVault(target: VaultMode) {
  const os = getHostOs()
  const handle = os.mode.switchVault(target)
  os.logger.log('info', 'vault.switch', target)
  os.ledger.append(target, 'nhi:host:00', 'vault.switch', [])
  return { vault: target, memoryDir: handle.memoryDir, quietHoursPolicy: handle.quietHoursPolicy }
}
