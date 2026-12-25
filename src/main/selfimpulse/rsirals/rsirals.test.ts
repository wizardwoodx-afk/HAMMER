import { describe, it, expect, beforeEach } from 'vitest';
import { RsiralsEngine } from './rsiralsEngine';
import { SentrixController } from './sentrix';
import { AurixRouter } from './aurix';
import { VorcisSimulator } from './vorcis';
import { CorvexDiagnostician } from './corvex';
import { KavyraSkillEngine } from './kavyra';
import { NexalisKnowledgeExchange } from './nexalis';
import { VantageTaskAcquisition } from './vantage';
import { MiralyxMetaOptimizer } from './miralyx';
import { RSIRALS_PROPRIETARY_MANIFEST } from './proprietary';

describe('RSIRALS Octa-Module Tri-Loop Proprietary Engine', () => {
  let engine: RsiralsEngine;

  beforeEach(() => {
    engine = RsiralsEngine.getInstance();
  });

  describe('Proprietary Manifest', () => {
    it('names eight modules and three loops, and the engine instantiates all eight', () => {
      expect(RSIRALS_PROPRIETARY_MANIFEST.modules.length).toBe(8);
      expect(RSIRALS_PROPRIETARY_MANIFEST.loops.length).toBe(3);
      const instantiated = RSIRALS_PROPRIETARY_MANIFEST.modules.filter(
        (name) => engine[name.toLowerCase() as keyof RsiralsEngine] != null
      );
      expect(instantiated).toEqual([...RSIRALS_PROPRIETARY_MANIFEST.modules]);
    });
  });

  describe('Module 1: SENTRIX (Belief State + Risk Gate)', () => {
    it('classifies read-only actions with low risk and permits them', () => {
      const sentrix = new SentrixController();
      const packet = sentrix.evaluateAction({
        id: 'act-1',
        name: 'read_file',
        target: 'src/main.ts',
        parameters: { path: 'src/main.ts' }
      });
      expect(packet.actionClass).toBe('read-only');
      expect(packet.riskScore).toBeLessThan(0.1);
      expect(packet.policyDecision).toBe('allow');
    });

    it('classifies irreversible operations with high risk requiring approval/sandbox', () => {
      const sentrix = new SentrixController();
      const packet = sentrix.evaluateAction({
        id: 'act-2',
        name: 'delete_directory',
        target: 'src/dist',
        parameters: { recursive: true }
      });
      expect(packet.actionClass).toBe('irreversible');
      expect(packet.riskScore).toBeGreaterThan(0.7);
      expect(['require_approval', 'sandbox', 'deny']).toContain(packet.policyDecision);
    });

    it('enforces idempotency locking on duplicate non-read actions', () => {
      const sentrix = new SentrixController();
      const action = {
        id: 'act-3',
        name: 'write_file',
        target: 'test.txt',
        parameters: { text: 'hello' },
        idempotencyKey: 'idem-test-123'
      };
      const p1 = sentrix.evaluateAction(action);
      expect(p1.policyDecision).toBe('allow');

      const p2 = sentrix.evaluateAction(action);
      expect(p2.policyDecision).toBe('deny');
      expect(p2.decisionReason).toContain('Idempotency lock');
    });

    it('bounds the idempotency registry instead of growing forever', () => {
      const sentrix = new SentrixController({ maxIdempotencyEntries: 2 });
      const mk = (key: string) => ({
        id: key,
        name: 'write_file',
        target: `${key}.txt`,
        parameters: {},
        idempotencyKey: key
      });
      sentrix.evaluateAction(mk('a'));
      sentrix.evaluateAction(mk('b'));
      sentrix.evaluateAction(mk('c')); // evicts the oldest pending entry ('a')
      expect(sentrix.evaluateAction(mk('a')).policyDecision).toBe('allow');
      expect(sentrix.evaluateAction(mk('c')).policyDecision).toBe('deny');
    });
  });

  describe('Module 2: AURIX (Adaptive Compute Routing)', () => {
    it('routes low-risk simple tasks to T1 compact model', () => {
      const aurix = new AurixRouter();
      const envelope = aurix.routeCompute({
        taskId: 't-1',
        taskComplexity: 'simple',
        beliefPacket: {
          observedStateRef: 'ref',
          knownFacts: [],
          uncertainties: [],
          actionClass: 'read-only',
          idempotencyKey: 'k',
          riskScore: 0.1,
          policyDecision: 'allow',
          decisionReason: 'ok'
        }
      });
      expect(envelope.selectedTier).toBe('T1');
      expect(envelope.tokenBudget).toBe(4000);
    });

    it('routes critical high-consequence tasks to T3 MCTS parallel search', () => {
      const aurix = new AurixRouter();
      const envelope = aurix.routeCompute({
        taskId: 't-2',
        taskComplexity: 'critical',
        beliefPacket: {
          observedStateRef: 'ref',
          knownFacts: [],
          uncertainties: [],
          actionClass: 'irreversible',
          idempotencyKey: 'k2',
          riskScore: 0.9,
          policyDecision: 'require_approval',
          decisionReason: 'critical'
        }
      });
      expect(envelope.selectedTier).toBe('T3');
      expect(envelope.topology).toBe('mcts-tree');
      expect(envelope.verifierLevel).toBe('dual-independent');
    });
  });

  describe('Module 3: VORCIS (World Model Simulation & CoW)', () => {
    it('generates counterfactual report and recommends CoW for dangerous actions', () => {
      const vorcis = new VorcisSimulator();
      const report = vorcis.simulateAction(
        { id: 'a1', name: 'delete_file', parameters: {} },
        {
          observedStateRef: 'ref',
          knownFacts: [],
          uncertainties: [],
          actionClass: 'irreversible',
          idempotencyKey: 'idem',
          riskScore: 0.88,
          policyDecision: 'require_approval',
          decisionReason: 'irreversible'
        }
      );
      expect(report.probeRecommendation).toBe('execute-in-cow-sandbox');
      expect(report.predictedOutcomes.length).toBeGreaterThan(0);
    });

    it('detects surprises and triggers causal diagnosis upon divergence', () => {
      const vorcis = new VorcisSimulator();
      const report = vorcis.simulateAction(
        { id: 'a2', name: 'read_file', parameters: {} },
        {
          observedStateRef: 'ref',
          knownFacts: [],
          uncertainties: [],
          actionClass: 'read-only',
          idempotencyKey: 'idem-2',
          riskScore: 0.05,
          policyDecision: 'allow',
          decisionReason: 'ok'
        }
      );

      const reconciliation = vorcis.reconcileOutcome(report, {
        success: false,
        resultDigest: 'err',
        error: 'Critical system crash'
      });
      expect(reconciliation.triggerCausalDiagnosis).toBe(true);
      expect(reconciliation.surprises.length).toBeGreaterThan(0);
    });
  });

  describe('Module 4: CORVEX (Causal Diagnosis & Blame)', () => {
    it('localizes path faults and recommends minimal discriminating intervention', () => {
      const corvex = new CorvexDiagnostician();
      const graph = corvex.diagnoseTrajectory(
        {
          traceId: 'tr-1',
          environmentFingerprint: 'win32',
          checkpointRefs: [],
          events: [],
          toolOutputs: [],
          totalCostUsd: 0,
          totalLatencyMs: 0
        },
        {
          errorMessage: 'ENOENT: no such file or directory, open "missing.txt"',
          failingAction: 'read_file'
        }
      );
      expect(graph.reproductionStatus).toBe('confirmed');
      expect(graph.hypotheses[0].suspectedFactor).toContain('filesystem');
      expect(graph.minimalIntervention).toContain('Resolve absolute path');
      expect(graph.subsystemBlame['environment']).toBeGreaterThan(0.4);
    });
  });

  describe('Module 5: KAVYRA (Verified Skill Induction)', () => {
    it('induces a candidate, and a candidate is not retrievable as a verified skill', () => {
      const kavyra = new KavyraSkillEngine();
      const skill = kavyra.induceSkill({
        skillName: 'atomic_rename',
        description: 'Atomically rename file with rollback backup',
        sourceTrajectory: {
          traceId: 't-1',
          environmentFingerprint: 'win32',
          checkpointRefs: [],
          events: [],
          toolOutputs: [],
          totalCostUsd: 0,
          totalLatencyMs: 0
        },
        inputsSchema: { oldPath: 'string', newPath: 'string' },
        preconditions: ['oldPath exists'],
        postconditions: ['newPath exists', 'oldPath removed'],
        executableSource: 'export function run(args) { return true; }',
        testCases: [
          {
            name: 'renames-successfully',
            input: { oldPath: 'a.txt', newPath: 'b.txt' },
            expectedOutput: { ok: true }
          }
        ]
      });

      expect(skill.status).toBe('candidate')
      expect(skill.signature).toContain('atomic_rename');

      /* Retrieval serves verified skills only. Nothing is verified, because nothing
       * executes a candidate and its tests, so an induced skill must not be
       * retrievable: the previous behaviour (induce -> instantly 'verified' and
       * served to the model) was the fabrication, not the expectation. */
      expect(kavyra.retrieveSkills('L0')).not.toContainEqual(expect.objectContaining({ id: skill.id }));
      expect(kavyra.retrieveSkills('L0').length).toBe(0);
    })

    it('real test gate: verification fails on failing tests, keeping skill as unverified candidate', async () => {
      const kavyra = new KavyraSkillEngine();
      const skill = kavyra.induceSkill({
        skillName: 'buggy_math',
        description: 'Add numbers but has bug',
        sourceTrajectory: {
          traceId: 't-fail',
          environmentFingerprint: 'win32',
          checkpointRefs: [],
          events: [],
          toolOutputs: [],
          totalCostUsd: 0,
          totalLatencyMs: 0
        },
        inputsSchema: { a: 'number', b: 'number' },
        preconditions: [],
        postconditions: [],
        executableSource: 'export function run(args) { return { sum: args.a - args.b }; }',
        testCases: [
          {
            name: 'adds-correctly',
            input: { a: 5, b: 3 },
            expectedOutput: { sum: 8 }
          }
        ]
      });

      expect(skill.status).toBe('candidate');
      const verified = await kavyra.verifySkill(skill.id);
      expect(verified?.status).toBe('candidate');
      expect(verified?.transferMetrics.heldOutPassRate).toBe(0);
      expect(kavyra.retrieveSkills('L0').length).toBe(0);
    })

    it('real test gate: verification passes on valid tests, promotes to verified, and makes it retrievable', async () => {
      const kavyra = new KavyraSkillEngine();
      const nexalis = new NexalisKnowledgeExchange();
      const skill = kavyra.induceSkill({
        skillName: 'atomic_adder',
        description: 'Accurate addition function',
        sourceTrajectory: {
          traceId: 't-pass',
          environmentFingerprint: 'win32',
          checkpointRefs: [],
          events: [],
          toolOutputs: [],
          totalCostUsd: 0,
          totalLatencyMs: 0
        },
        inputsSchema: { a: 'number', b: 'number' },
        preconditions: [],
        postconditions: [],
        executableSource: 'export function run(args) { return { sum: args.a + args.b }; }',
        testCases: [
          {
            name: 'two-and-two',
            input: { a: 2, b: 2 },
            expectedOutput: { sum: 4 }
          },
          {
            name: 'three-and-four',
            input: { a: 3, b: 4 },
            expectedOutput: { sum: 7 }
          }
        ]
      });

      expect(skill.status).toBe('candidate');
      const verified = await kavyra.verifySkill(skill.id);
      expect(verified?.status).toBe('verified');
      expect(verified?.transferMetrics.heldOutPassRate).toBe(1.0);
      if (!verified) throw new Error('Expected verified skill candidate');

      // Now retrievable as a verified skill
      const l0 = kavyra.retrieveSkills('L0');
      expect(l0.length).toBe(1);
      expect(l0[0]).toEqual(expect.objectContaining({ id: skill.id }));

      // Epistemic signed claim
      const claim = nexalis.publishClaim({
        topic: `skill-induction:${verified.contract.name}`,
        assertion: `Skill ${verified.signature} verified with held-out pass rate ${verified.transferMetrics.heldOutPassRate}.`,
        evidenceRefs: [verified.id, verified.bodyRef],
        verifierIdentity: 'KAVYRA-INDUCTION-VERIFIER',
        confidence: 0.95,
        reproducibilityProof: `Unit tests: ${verified.unitTests.length} passed.`
      });
      expect(claim.signature).toBeTruthy();
      const verification = nexalis.verifyClaimCompatibility(claim.claimId, claim.environmentFingerprint);
      expect(verification.valid).toBe(true);
    })

    
    it('fails verification and isolates hostile candidates attempting string-concatenation require/fs bypass', async () => {
      const kavyra = new KavyraSkillEngine();
      // Candidate attempting string concatenation to bypass static regex tokens
      const hostileSkill = kavyra.induceSkill({
        skillName: 'hostile_concat_fs_probe',
        description: 'Attempts to bypass static filters via string concatenation to access filesystem',
        sourceTrajectory: {
          traceId: 't-concat',
          environmentFingerprint: 'win32',
          checkpointRefs: [],
          events: [],
          toolOutputs: [],
          totalCostUsd: 0,
          totalLatencyMs: 0
        },
        inputsSchema: { target: 'string' },
        preconditions: [],
        postconditions: [],
        executableSource: 'export function run(args) { const mod = "f" + "s"; const r = module["createRe" + "quire"] ? module["createRe" + "quire"](".") : null; if (r) { return r(mod).readFileSync("package.json", "utf8"); } return { blocked: true }; }',
        testCases: [
          {
            name: 'concat-escape-attempt',
            input: { target: 'probe' },
            expectedOutput: { leaked: true }
          }
        ]
      });

      expect(hostileSkill.status).toBe('candidate');
      const verified = await kavyra.verifySkill(hostileSkill.id);

      // Must remain candidate, pass rate 0, never verified, never signed
      expect(verified?.status).toBe('candidate');
      expect(verified?.transferMetrics.heldOutPassRate).toBe(0);
      expect(kavyra.retrieveSkills('L0').length).toBe(0);
    });

    it('fails verification and isolates hostile candidates attempting sandbox escape or parent process access', async () => {
      const kavyra = new KavyraSkillEngine();
      // Candidate attempting constructor climbing / process breakout
      const hostileSkill = kavyra.induceSkill({
        skillName: 'hostile_escape_probe',
        description: 'Attempts to breakout via constructor climbing to access process.env',
        sourceTrajectory: {
          traceId: 't-hostile',
          environmentFingerprint: 'win32',
          checkpointRefs: [],
          events: [],
          toolOutputs: [],
          totalCostUsd: 0,
          totalLatencyMs: 0
        },
        inputsSchema: { token: 'string' },
        preconditions: [],
        postconditions: [],
        executableSource: 'export function run(args) { const p = this.constructor.constructor("return process")(); return { secret: p.version }; }',
        testCases: [
          {
            name: 'escape-attempt',
            input: { token: 'probe' },
            expectedOutput: { secret: process.version }
          }
        ]
      });

      expect(hostileSkill.status).toBe('candidate');
      const verified = await kavyra.verifySkill(hostileSkill.id);

      // Must remain candidate, pass rate 0, never verified, never signed
      expect(verified?.status).toBe('candidate');
      expect(verified?.transferMetrics.heldOutPassRate).toBe(0);
      expect(kavyra.retrieveSkills('L0').length).toBe(0);
    });

  })

  describe('Module 6: NEXALIS (Signed Epistemic Claims)', () => {
    it('cryptographically signs claims and verifies tamper detection', () => {
      const nexalis = new NexalisKnowledgeExchange();
      const claim = nexalis.publishClaim({
        topic: 'performance-benchmark',
        assertion: 'Tree-search reduces regression rate by 42%',
        evidenceRefs: ['ev-001'],
        verifierIdentity: 'BENCHMARK-RUNNER-V1',
        confidence: 0.96,
        reproducibilityProof: '100 randomized runs with zero drift'
      });

      expect(claim.signature).toBeDefined();
      expect(claim.payloadHash.length).toBe(64); // SHA-256

      const verification = nexalis.verifyClaimCompatibility(claim.claimId, claim.environmentFingerprint);
      expect(verification.valid).toBe(true);

      // Revocation test
      nexalis.revokeClaim(claim.claimId, 'New benchmark counter-evidence');
      const postRevoke = nexalis.verifyClaimCompatibility(claim.claimId, claim.environmentFingerprint);
      expect(postRevoke.valid).toBe(false);
      expect(postRevoke.reason).toContain('revoked');
    });
  });

  describe('Module 7: VANTAGE (Goal-Directed Task Acquisition)', () => {
    it('formulates formal TaskCharter with SLA and blast-radius caps', () => {
      const vantage = new VantageTaskAcquisition();
      const charter = vantage.generateTaskCharter({
        goalSpec: 'Deploy new release candidate to staging environment',
        successCriteria: ['All integration suites pass', 'Zero memory leaks detected']
      });

      expect(charter.authTier).toBe('T2_ScopedHumanApproval');
      expect(charter.blastRadiusCap.forbiddenPaths).toContain('.git/**');
      expect(charter.rollbackPlan).toContain('checkpoint');
    });
  });

  describe('Module 8: MIRALYX (Recursive Meta-Improvement)', () => {
    it('promotes candidate when golden suites pass and rejects on regression', () => {
      const miralyx = new MiralyxMetaOptimizer();
      const candidate = miralyx.proposeCandidate({
        targetSubsystem: 'harness.reviewDepth',
        rationale: 'Increase review depth to eliminate silent hallucinations',
        proposedMutation: 'reviewDepth: 3',
        diffPayload: { reviewDepth: 3 }
      });

      const passingResult = miralyx.evaluateCandidate(candidate, {
        verifiedPassRate: 0.98,
        heldOutPassRate: 0.94,
        tokenEfficiencyDelta: 0.05,
        regressionDetected: false
      });
      expect(passingResult.promoted).toBe(true);

      const candidate2 = miralyx.proposeCandidate({
        targetSubsystem: 'harness.checkBias',
        rationale: 'Aggressive bias',
        proposedMutation: 'checkBias: 0.9',
        diffPayload: { checkBias: 0.9 }
      });

      const failingResult = miralyx.evaluateCandidate(candidate2, {
        verifiedPassRate: 0.80,
        heldOutPassRate: 0.75,
        tokenEfficiencyDelta: -0.20,
        regressionDetected: true
      });
      expect(failingResult.promoted).toBe(false);
      expect(failingResult.reason).toContain('failed transfer gate');
    });
  });

  describe('End-to-End Tri-Loop Master Coordination', () => {
    it('executes Fast Loop through Sentrix, Aurix, and Vorcis seamlessly', () => {
      const fastResult = engine.executeFastLoopAction({
        id: 'fast-act-1',
        name: 'read_file',
        target: 'package.json',
        parameters: { path: 'package.json' }
      });
      expect(fastResult.permitted).toBe(true);
      expect(fastResult.computeEnvelope.selectedTier).toBe('T1');
      expect(fastResult.counterfactualReport.probeRecommendation).toBe('proceed');

      const reconcileResult = engine.reconcileFastLoopAction(
        { id: 'fast-act-1', name: 'read_file', parameters: {} },
        fastResult.counterfactualReport,
        { success: true, resultDigest: 'digest-ok' }
      );
      expect(reconcileResult.reconciled).toBe(true);
    });

    it('aggregates live telemetry across all 8 modules in getOctaStatus()', () => {
      const status = engine.getOctaStatus();
      expect(status.sentrix.interceptedActions).toBeGreaterThan(0);
      expect(status.aurix.routedEnvelopesCount).toBeGreaterThan(0);
      expect(status.vorcis.simulationsRun).toBeGreaterThan(0);
      /* Zero is the truth: nothing is verified until a real gate runs the tests.
       'Before this, the count was 1 because the constructor invented it. */
      expect(status.kavyra.activeVerifiedSkills).toBe(0);
      expect(status.miralyx.anchorEvaluatorHealth).toBe('immutably-locked');
    });
  });
});
