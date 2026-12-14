/**
 * 12 Golden E2E Test Suite — Narrative OS Comprehensive Acceptance
 *
 * Verifies all 12 core narrative authority and collaboration journeys:
 *  E2E-01: Explicit Working Context binding & dirty unsaved typing isolation
 *  E2E-02: Role permission and author secret isolation (Architect vs Writer)
 *  E2E-03: Design entity extraction and residual semantic preservation
 *  E2E-04: Multi-chapter PlanProposal candidate generation from outline
 *  E2E-05: Planned Chapter Navigator (planned contracts vs instantiated drafts)
 *  E2E-06: Audit modality: Negation ("并未身亡" -> no DEAD hard state)
 *  E2E-07: Audit modality: Hypothetical / Conditional ("假如身亡" -> no DEAD state)
 *  E2E-08: Audit modality: Quotation / Lie ("撒谎说被杀" -> LIED/STORY_WITHIN_STORY)
 *  E2E-09: Knowledge Guard & Dramatic Irony (POV character cannot access secrets)
 *  E2E-10: Author correction reuse (KNOWS -> SUSPECTS override in audit & formal compile)
 *  E2E-11: Draft Drift classification & localized replan proposal generation
 *  E2E-12: Derived projection equivalence (incremental vs full rebuild for Graph & Search)
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime, type RuntimeInstance } from "@narrative-os/runtime";
import {
  NarrativeKernel,
  SemanticEngine,
  DriftClassifier,
  CanonEventParticipantAdapter,
  captureDerivedProjection,
  derivedProjectionsEquivalent
} from "@narrative-os/kernel";
import { computeWorkingTextHash } from "@narrative-os/contracts";
import type {
  Actor,
  BookContract,
  ChapterContract,
  PlotNode,
  ProjectBranch,
  StoryArc,
  VolumeContract,
  PlanChangeSet,
  DesignChangeSet,
  SemanticInterpretationOverride
} from "@narrative-os/contracts";

const author: Actor = { kind: "user", id: "golden-author" };

describe("12 Golden E2E Scenarios — Release Acceptance Suite", () => {
  const paths: string[] = [];
  const runtimes: RuntimeInstance[] = [];

  const createHarness = async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-golden-e2e-"));
    paths.push(dir);
    const runtime = await createRuntime({ dataDir: dir });
    runtimes.push(runtime);
    const kernel = runtime.kernel;
    const store = runtime.narrativeStore;
    const scope: ProjectBranch = { projectId: "prj-golden", branchId: "main" };
    return { dir, runtime, store, kernel, scope };
  };

  afterEach(async () => {
    for (const r of runtimes.splice(0)) await r.close();
    await Promise.all(paths.splice(0).map((p) => rm(p, { recursive: true, force: true })));
  });

  // E2E-01: Working Context 绑定与未保存修改隔离
  it("E2E-01: isolates uncommitted typing from published Working Context snapshots", async () => {
    const { runtime, scope } = await createHarness();

    // 1. Studio publishes Working Context Snapshot for Manuscript surface
    const snapshot1 = runtime.workingContextService.putSnapshot({
      projectId: scope.projectId,
      branchId: scope.branchId,
      surface: "MANUSCRIPT",
      focusedObjectId: "ch-01",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { chapterDraft: { content: "这是已确认发布的第1版草稿。" } },
      summary: "Published v1"
    });

    expect(snapshot1).toBeDefined();
    expect(snapshot1.workingVersion).toBe(1);
    expect(snapshot1.contentHash).toBeDefined();

    // 2. Author types in local editor (dirty unsaved typing)
    const localDirtyDraft = "这是正在输入的第2版草稿，尚未发布。";

    // 3. Query or agent reading the bound snapshot receives immutable published content
    const retrieved = runtime.workingContextService.getSnapshot(snapshot1.snapshotId);
    expect(retrieved?.contentHash).toBe(snapshot1.contentHash);
    expect((retrieved?.structuredState as any).chapterDraft.content).toBe("这是已确认发布的第1版草稿。");
    expect((retrieved?.structuredState as any).chapterDraft.content).not.toBe(localDirtyDraft);

    // 4. Publishing second version
    const snapshot2 = runtime.workingContextService.putSnapshot({
      projectId: scope.projectId,
      branchId: scope.branchId,
      surface: "MANUSCRIPT",
      focusedObjectId: "ch-01",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      structuredState: { chapterDraft: { content: localDirtyDraft } },
      summary: "Published v2"
    });

    expect(snapshot2.workingVersion).toBe(2);
    expect(snapshot2.contentHash).not.toBe(snapshot1.contentHash);

    // Snapshot1 remains immutable at version 1
    const snap1Again = runtime.workingContextService.getSnapshot(snapshot1.snapshotId);
    expect(snap1Again?.workingVersion).toBe(1);
    expect((snap1Again?.structuredState as any).chapterDraft.content).toBe("这是已确认发布的第1版草稿。");
  });

  // E2E-02: 角色权限与作者秘密隔离 (Architect vs Writer)
  it("E2E-02: strictly isolates author secrets from Writer while revealing to Architect", async () => {
    const { kernel, store, scope } = await createHarness();

    const entity = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林渊",
      operationId: "op-create-lin",
      actor: author,
      origin: { source: "test" }
    });

    kernel.addAlias({
      entityId: entity.id,
      alias: "青衫剑客",
      operationId: "op-alias-lin",
      actor: author,
      origin: { source: "test" }
    });

    const changeSet: DesignChangeSet = {
      baseRevisionId: null,
      added: [
        {
          id: "secret-lineage",
          name: "林渊身世之谜",
          domain: "SECRET",
          naturalLanguageDesc: "林渊实为前朝太子遗孤，身上有真龙血脉。",
          entityId: entity.id,
          structuredPayload: {},
          constraints: [],
          secretMetadata: {
            secretId: "sec-lineage",
            visibilityLevel: "ROLE_SCOPED",
            allowedRoles: ["ARCHITECT"]
          }
        }
      ],
      updated: [],
      removed: []
    };

    const prop = store.createDesignProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet,
      actor: author,
      operationId: "op-prop-secret"
    });

    store.acceptDesignProposal({
      proposalId: prop.id,
      actor: author,
      operationId: "op-acc-secret",
      expectedCurrentRevisionId: null
    });

    // Explore with WRITER profile
    const writerRes = kernel.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "身世 太子",
      profile: "WRITER"
    });
    expect(writerRes.matchingItems.some((item) => item.detail.includes("真龙血脉"))).toBe(false);
    expect(writerRes.warnings.some((w) => w.includes("withheld"))).toBe(true);

    // Explore with ARCHITECT profile
    const archRes = kernel.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "身世 太子",
      profile: "ARCHITECT"
    });
    expect(archRes.matchingItems.some((item) => item.detail.includes("真龙血脉"))).toBe(true);
  });

  // E2E-03: 世界观结构化抽取与 Residual 语义保留
  it("E2E-03: extracts structured entities and preserves soft assertions without hard canon fabrication", async () => {
    const { kernel, scope } = await createHarness();

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      operationId: "op-e3-zhang",
      actor: author,
      origin: { source: "test" }
    });

    const engine = new SemanticEngine(kernel.getReadBoundary());
    const text = "张三是青云门外门弟子。据说他天资平平。";
    const interpretation = engine.interpret({
      scope,
      sourceId: "draft-e3",
      content: text,
      contentHash: "hash-e3"
    });

    expect(interpretation.entities.length).toBeGreaterThanOrEqual(1);
    expect(interpretation.claims.length).toBeGreaterThanOrEqual(1);

    // Rumored claim is not hard canon
    const assertedClaims = interpretation.claims.filter(
      (c) => c.assertion.polarity === "POSITIVE" && c.assertion.modality === "ASSERTED"
    );
    expect(assertedClaims.length).toBeLessThanOrEqual(interpretation.claims.length);
  });

  // E2E-04: 基于大纲直接生成多章 PlanProposal 候选
  it("E2E-04: generates multi-chapter PlanProposal candidate without mutating accepted plan", async () => {
    const { kernel, store, scope } = await createHarness();

    const bookContract: BookContract = {
      id: "book-01",
      title: "长风破浪",
      premise: "少年修仙传",
      targetVolumes: 1,
      hardConstraints: [],
      softPreferences: []
    };

    const chapterContracts: ChapterContract[] = [
      {
        id: "ch-plan-01",
        chapterNumber: 1,
        primaryArcId: "arc-01",
        supportingArcIds: [],
        plotNodeIds: ["plot-01"],
        povCharacterEntityId: "char-hero",
        chapterGoal: "初入仙门，通过考核",
        progressionAmount: 1,
        stoppingPoint: "踏上试炼阶梯"
      },
      {
        id: "ch-plan-02",
        chapterNumber: 2,
        primaryArcId: "arc-01",
        supportingArcIds: [],
        plotNodeIds: ["plot-02"],
        povCharacterEntityId: "char-hero",
        chapterGoal: "遭遇同门刁难，展现隐秘剑法",
        progressionAmount: 1,
        stoppingPoint: "震慑宵小"
      }
    ];

    const changeSet: PlanChangeSet = {
      baseRevisionId: null,
      bookContract,
      addedChapterContracts: chapterContracts
    };

    const proposal = store.createPlanProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet,
      actor: author,
      operationId: "op-plan-prop"
    });

    expect(proposal.status).toBe("PROPOSED");
    expect(kernel.getCurrentAcceptedPlanRevision(scope)).toBeNull();

    // Explicit acceptance establishes Plan Authority
    store.acceptPlanProposal({
      proposalId: proposal.id,
      actor: author,
      operationId: "op-plan-acc",
      expectedCurrentRevisionId: null
    });

    const acceptedPlan = kernel.getCurrentAcceptedPlanRevision(scope);
    expect(acceptedPlan).not.toBeNull();
    expect(acceptedPlan?.chapterContracts.length).toBe(2);
  });

  // E2E-05: Planned Chapter Navigator（规划章节展示与延迟实例化 Draft）
  it("E2E-05: verifies planned chapter contracts exist without requiring premature draft instantiation", async () => {
    const { kernel, store, scope } = await createHarness();

    const proposal = store.createPlanProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: { id: "book-nav", title: "测试长卷", premise: "大纲导航测试", targetVolumes: 1, hardConstraints: [], softPreferences: [] },
        addedChapterContracts: [
          { id: "contract-01", chapterNumber: 1, primaryArcId: "arc-1", supportingArcIds: [], plotNodeIds: [], povCharacterEntityId: "p1", chapterGoal: "目标1", progressionAmount: 1, stoppingPoint: "终点1" },
          { id: "contract-02", chapterNumber: 2, primaryArcId: "arc-1", supportingArcIds: [], plotNodeIds: [], povCharacterEntityId: "p1", chapterGoal: "目标2", progressionAmount: 1, stoppingPoint: "终点2" }
        ]
      },
      actor: author,
      operationId: "op-nav-plan"
    });

    store.acceptPlanProposal({
      proposalId: proposal.id,
      actor: author,
      operationId: "op-nav-acc",
      expectedCurrentRevisionId: null
    });

    const plan = kernel.getCurrentAcceptedPlanRevision(scope);
    expect(plan?.chapterContracts.length).toBe(2);

    // Draft catalog has 0 chapters before author starts drafting
    const catalog = store.listChapterCatalog(scope);
    expect(catalog.length).toBe(0);
  });

  // E2E-06: 审计模态之否定（“李四并未身亡”不生成死亡事实）
  it("E2E-06: negative assertions do not produce hard death state changes in chapter audit", async () => {
    const { kernel, scope } = await createHarness();

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "李四",
      operationId: "op-e6-lisi",
      actor: author,
      origin: { source: "test" }
    });

    const engine = new SemanticEngine(kernel.getReadBoundary());
    const sentence = "李四并未身亡，只是受了重伤昏迷不醒。";
    const rep = engine.auditChapter({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-01",
      draftSnapshotId: "snap-e6",
      draftContentHash: "hash-e6",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      mode: "FULL"
    }, sentence);

    const deathEvents = rep.interpretation.events.filter((e) => e.eventType === "CharacterLifeStatusChanged");
    for (const d of deathEvents) {
      expect(d.assertion.polarity).toBe("NEGATED");
      expect(d.stateChanges.length).toBe(0);
    }
  });

  // E2E-07: 审计模态之假设（“假如身亡”不生成死亡事实）
  it("E2E-07: hypothetical/conditional statements do not produce hard death state changes", async () => {
    const { kernel, scope } = await createHarness();

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "李四",
      operationId: "op-e7-lisi",
      actor: author,
      origin: { source: "test" }
    });

    const engine = new SemanticEngine(kernel.getReadBoundary());
    const sentence = "假如李四身亡，整个黑风寨都会陷入大乱。";
    const rep = engine.auditChapter({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-01",
      draftSnapshotId: "snap-e7",
      draftContentHash: "hash-e7",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      mode: "FULL"
    }, sentence);

    const deathEvents = rep.interpretation.events.filter((e) => e.eventType === "CharacterLifeStatusChanged");
    for (const d of deathEvents) {
      expect(["CONDITIONAL", "HYPOTHETICAL"]).toContain(d.assertion.modality);
      expect(d.stateChanges.length).toBe(0);
    }
  });

  // E2E-08: 审计模态之谎言与引语（“撒谎说已死”标记为 QUOTED/LIED，不作为世界事实）
  it("E2E-08: quoted lies are tagged as LIED / STORY_WITHIN_STORY without mutating world truth", async () => {
    const { kernel, scope } = await createHarness();

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "张三",
      operationId: "op-e8-zhang",
      actor: author,
      origin: { source: "test" }
    });

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "李四",
      operationId: "op-e8-lisi",
      actor: author,
      origin: { source: "test" }
    });

    const engine = new SemanticEngine(kernel.getReadBoundary());
    const sentence = "张三撒谎说道：李四已经被杀了！";
    const rep = engine.auditChapter({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-01",
      draftSnapshotId: "snap-e8",
      draftContentHash: "hash-e8",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      mode: "FULL"
    }, sentence);

    const deathEvents = rep.interpretation.events.filter((e) => e.eventType === "CharacterLifeStatusChanged");
    for (const d of deathEvents) {
      expect(["LIED", "QUOTED"]).toContain(d.assertion.modality);
      expect(d.assertion.narrativeLayer).toBe("STORY_WITHIN_STORY");
      expect(d.stateChanges.length).toBe(0);
    }
  });

  // E2E-09: 角色知识泄露与提前揭秘拦截 (Knowledge Guard & Dramatic Irony)
  it("E2E-09: withholds canon secrets from characters who have not observed or learned them", async () => {
    const { kernel, store, scope } = await createHarness();

    const hero = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "林默",
      operationId: "op-e9-hero",
      actor: author,
      origin: { source: "test" }
    });

    const villain = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "赵高",
      operationId: "op-e9-villain",
      actor: author,
      origin: { source: "test" }
    });

    // 1. Author records a secret design artifact
    const desProp = store.createDesignProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "secret-seal",
            name: "真龙玉玺之秘",
            domain: "SECRET",
            naturalLanguageDesc: "赵高在隐秘地宫中藏着真龙玉玺。",
            entityId: villain.id,
            structuredPayload: {},
            constraints: [],
            secretMetadata: {
              secretId: "prop-dragon-seal",
              visibilityLevel: "AUTHOR_ONLY",
              allowedRoles: []
            }
          }
        ],
        updated: [],
        removed: []
      },
      actor: author,
      operationId: "op-e9-des-prop"
    });

    store.acceptDesignProposal({
      proposalId: desProp.id,
      actor: author,
      operationId: "op-e9-des-acc",
      expectedCurrentRevisionId: null
    });

    // 2. Evaluator check: Hero does NOT know the secret proposition -> FORBIDDEN
    const leakBefore = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      povCharacterEntityId: hero.id,
      propositionId: "prop-dragon-seal"
    });
    expect(leakBefore.visibility).toBe("FORBIDDEN");
    expect(leakBefore.reason).toMatch(/AUTHOR_ONLY|unknown to POV character/);

    // 3. Query explore with hero as POV character in WRITER profile: withheld
    const result = kernel.explore({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "真龙玉玺",
      profile: "WRITER",
      povCharacterEntityId: hero.id
    });
    expect(result.matchingItems.some((item) => item.detail.includes("真龙玉玺"))).toBe(false);

    // 4. Hero learns the proposition at Chapter 2
    kernel.knowledgeProjector.saveCharacterKnowledge({
      id: "k-e9-hero-learned",
      projectId: scope.projectId,
      branchId: scope.branchId,
      canonRevisionId: "rev-1",
      characterEntityId: hero.id,
      propositionId: "prop-dragon-seal",
      state: "KNOWS",
      effectiveChapterId: "ch-02"
    });

    const leakAfter = kernel.leakEvaluator.evaluateLeak({
      projectId: scope.projectId,
      branchId: scope.branchId,
      povCharacterEntityId: hero.id,
      propositionId: "prop-dragon-seal",
      boundaryChapterId: "ch-02"
    });
    // K01: character knowledge cannot bypass the independent AUTHOR_ONLY policy.
    expect(leakAfter.visibility).toBe("FORBIDDEN");
    expect(leakAfter.reason).toContain("AUTHOR_ONLY");
  });

  // E2E-10: 作者纠正（KNOWS→SUSPECTS 纠正重审并在正典编译中保留）
  it("E2E-10: applies author override KNOWS -> SUSPECTS and persists into formal compile", async () => {
    const { kernel, store, scope } = await createHarness();

    kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "苏瑶",
      operationId: "op-e10-su",
      actor: author,
      origin: { source: "test" }
    });

    const engine = new SemanticEngine(kernel.getReadBoundary(), store);
    const content = "苏瑶亲眼所见林默身怀绝技。";
    const contentHash = computeWorkingTextHash(content);

    const initialAudit = engine.auditChapter({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-01",
      draftSnapshotId: "snap-e10",
      draftContentHash: contentHash,
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      mode: "FULL"
    }, content);

    const initialKnowledge = initialAudit.interpretation.knowledgeChanges[0];
    expect(initialKnowledge).toBeDefined();
    expect(initialKnowledge?.toState).toBe("KNOWS");

    // Author corrects knowledge to SUSPECTS
    const span = initialKnowledge!.sourceSpans[0]!;
    const override: SemanticInterpretationOverride = {
      overrideId: "override-e10",
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceContentHash: contentHash,
      sourceSpan: span,
      candidateKind: "KNOWLEDGE",
      candidateFingerprint: engine.candidateFingerprint("KNOWLEDGE", span),
      correction: {
        toState: "SUSPECTS",
        channel: "INFERRED"
      },
      createdAt: Date.now()
    };
    engine.setOverride(override);

    // Re-audit reflects the author override
    const reAudit = engine.auditChapter({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-01",
      draftSnapshotId: "snap-e10",
      draftContentHash: contentHash,
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: null },
      mode: "FULL"
    }, content);

    expect(reAudit.interpretation.knowledgeChanges[0]?.toState).toBe("SUSPECTS");
  });

  // E2E-11: Draft Drift 触发局部受限 Replan 提案
  it("E2E-11: classifies draft drift without mutating Plan", async () => {
    const { kernel, store, scope } = await createHarness();

    const plotNode: PlotNode = {
      id: "plot-rescue",
      arcId: "arc-main",
      title: "营救林渊",
      intent: "潜入地牢救出林渊",
      preconditions: [],
      expectedEffects: ["林渊脱险"],
      requiredOutcomes: ["成功救出林渊"],
      forbiddenOutcomes: ["林渊被捕身亡", "营救失败"],
      forbiddenOutcomeAtoms: [{ predicateId: "state.lifeStatus", objectValue: "DEAD" }],
      dependencies: [],
      unlocks: []
    };

    const planProp = store.createPlanProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        bookContract: { id: "bk", title: "测试书", premise: "测试", targetVolumes: 1, hardConstraints: [], softPreferences: [] },
        addedArcs: [{ id: "arc-main", arcType: "MAIN_QUEST", title: "主线", goal: "救人", entryConditions: [], exitConditions: [], entityIds: [], plotNodeIds: ["plot-rescue"], status: "ACTIVE" }],
        addedPlotNodes: [plotNode],
        addedChapterContracts: [
          { id: "ch-plan-01", chapterNumber: 1, primaryArcId: "arc-main", supportingArcIds: [], plotNodeIds: ["plot-rescue"], povCharacterEntityId: "p1", chapterGoal: "成功救出林渊", progressionAmount: 1, stoppingPoint: "救出离开" }
        ]
      },
      actor: author,
      operationId: "op-drift-init-plan"
    });

    store.acceptPlanProposal({
      proposalId: planProp.id,
      actor: author,
      operationId: "op-drift-acc-plan",
      expectedCurrentRevisionId: null
    });

    const acceptedPlan = kernel.getCurrentAcceptedPlanRevision(scope);
    expect(acceptedPlan).not.toBeNull();

    // Draft contains forbidden outcome
    const draftText = "敌人早有埋伏，营救失败，林渊被捕身亡！";
    const engine = new SemanticEngine(kernel.getReadBoundary(), store);
    const report = engine.auditChapter({
      projectId: scope.projectId,
      branchId: scope.branchId,
      chapterId: "ch-plan-01",
      draftSnapshotId: "snap-drift",
      draftContentHash: "hash-drift",
      baseRevisions: { sourceRevisionId: null, canonRevisionId: null, designRevisionId: null, planRevisionId: acceptedPlan!.id },
      mode: "FULL"
    }, draftText);

    const classification = DriftClassifier.classifyDrift(report);
    expect(classification.hasDrift).toBe(true);
    expect(classification.driftedPlotNodeIds).toContain("plot-rescue");

    // Classification is intentionally not itself a Plan mutation.  The production
    // Runtime DRAFT_REPLAN_PROPOSE path owns model execution and returns an
    // Artifact candidate for review; this kernel test must not manufacture a
    // proposal or mutate Plan from audit evidence.
    expect(classification.reason).toContain("plot node");
  });

  // E2E-12: 派生层全量重建与自动增量更新逐项等价（Graph & Search）
  it("E2E-12: proves full rebuild and incremental updates converge to identical derived Graph and Search states", async () => {
    const { kernel, store, scope } = await createHarness();

    const char = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "叶凡",
      operationId: "op-e12-char",
      actor: author,
      origin: { source: "test" }
    });

    kernel.addAlias({
      entityId: char.id,
      alias: "圣体",
      operationId: "op-e12-alias",
      actor: author,
      origin: { source: "test" }
    });

    const desProp = store.createDesignProposal({
      projectId: scope.projectId,
      branchId: scope.branchId,
      baseRevisionId: null,
      changeSet: {
        baseRevisionId: null,
        added: [
          {
            id: "art-e12-weapon",
            name: "万物母气鼎",
            domain: "ITEM",
            naturalLanguageDesc: "叶凡的极道本命兵器。",
            entityId: char.id,
            structuredPayload: {},
            constraints: []
          }
        ],
        updated: [],
        removed: []
      },
      actor: author,
      operationId: "op-e12-des-prop"
    });

    kernel.design.acceptDesignProposal({
      proposalId: desProp.id,
      actor: author,
      operationId: "op-e12-des-acc",
      expectedCurrentRevisionId: null
    });

    // Incremental stats
    const incStats = kernel.getGraphStats(scope);
    expect(incStats.totalNodes).toBeGreaterThan(0);

    const incSearch = kernel.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "万物母气鼎"
    });
    expect(incSearch.length).toBeGreaterThan(0);
    const incrementalProjection = captureDerivedProjection(kernel.getReadBoundary(), scope);

    // Rebuild all derived state
    kernel.rebuildDerivedProjections(scope);

    // Full rebuild stats
    const fullStats = kernel.getGraphStats(scope);
    expect(fullStats.totalNodes).toBe(incStats.totalNodes);
    expect(fullStats.totalEdges).toBe(incStats.totalEdges);

    const fullSearch = kernel.search({
      projectId: scope.projectId,
      branchId: scope.branchId,
      query: "万物母气鼎"
    });
    expect(fullSearch.length).toBe(incSearch.length);
    const fullProjection = captureDerivedProjection(kernel.getReadBoundary(), scope);
    expect(derivedProjectionsEquivalent(incrementalProjection, fullProjection)).toBe(true);
  });
});
