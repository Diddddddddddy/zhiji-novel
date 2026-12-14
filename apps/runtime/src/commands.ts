import {
  NarrativeAuthorityError,
  type Actor,
  type ChapterOverviewItem,
  type ChapterSourceStatus,
  type CommandEnvelope,
  type CommandResponse,
  type ProjectBranch,
  type QueryEnvelope,
  type QueryResponse,
  type RuntimeCommand,
  type RuntimeQuery,
  type RuntimeHealth,
  type ProjectSummary,
  type WorkingDraft,
  type SourceRevision,
  type ResolutionKind,
  type ResolvedPromptBundle,
  type NarrativeAgentOperationType
} from "@narrative-os/contracts";
import { randomUUID, createHash } from "node:crypto";
import { isLoopbackModelEndpoint } from "./provider-factory.js";
import {
  extractKeyVerbatimQuotes,
  normalizeNarrativeReadPolicy,
  runDeterministicChapterGate,
  type NarrativeKernel,
  type PriorChapterTextRef
} from "@narrative-os/kernel";
import type {
  OperationManager,
  AgentOperationRunner,
  WorkflowEngine,
  ModelProvider
} from "@narrative-os/agent-adapter";
import type { SettingsManager } from "./settings.js";
import type { ModelProviderFactory } from "./provider-factory.js";
import type { AuthorityConfig } from "./authority-config.js";
import type { DerivedWorker } from "./derived-worker.js";
import type { AuthoringService } from "./authoring-service.js";
import type { EasyWritingImporter } from "./import-easy-writing.js";
import type { ReviewService } from "./review-service.js";
import type {
  SqliteNarrativeStore,
  SqliteProjectDirectoryStore,
  SqlitePromptStore,
  SqlitePiSessionRegistryStore
} from "@narrative-os/storage-sqlite";
import type { ProjectAssetService } from "./project-assets.js";
import { validateAgentOperation } from "./agent-operation-policy.js";
import type { PiSessionService } from "./pi/pi-session-service.js";
import type { PiResourceService } from "./pi/pi-resource-service.js";
import { previewPiIntent } from "./pi/pi-intent-preview.js";
import type { WorkingContextService } from "./working-context-service.js";
import type { ArtifactService } from "./artifact-service.js";
import type { ArtifactApplyCoordinator } from "./artifact-apply-coordinator.js";
import type { DraftReplanService } from "./draft-replan-service.js";
import type { ChapterAuditService } from "./chapter-audit-service.js";
import type { PiAttachmentService } from "./pi/pi-attachment-service.js";
import type { SourceStructuringService } from "./pi/source-structuring-service.js";
import { ChapterConsolidationService } from "./chapter-consolidation-service.js";
import { buildChapterHandoffPreview, buildWriterHandoffProjection } from "./pi/writer-handoff.js";
import { WikiThreadCompilerService } from "./wiki-thread-compiler-service.js";
import { AdversarialCriticService } from "./adversarial-critic-service.js";
import { runChapterEditorialPass } from "./chapter-editorial-pass.js";
import type { RuntimeLogger } from "./observability/logger.js";

export interface CommandDispatcherContext {
  readonly kernel: NarrativeKernel;
  readonly narrativeStore?: SqliteNarrativeStore | undefined;
  readonly manager: OperationManager;
  readonly runner: AgentOperationRunner;
  readonly workflowEngine: WorkflowEngine;
  readonly settings: SettingsManager;
  readonly providerFactory: ModelProviderFactory;
  readonly authorityConfig: AuthorityConfig;
  readonly derivedWorker: DerivedWorker;
  readonly authoringService: AuthoringService;
  readonly importer: EasyWritingImporter;
  readonly reviewService: ReviewService;
  readonly directory: SqliteProjectDirectoryStore;
  readonly projectAssets: ProjectAssetService;
  readonly promptStore: SqlitePromptStore;
  readonly piSessionRegistryStore: SqlitePiSessionRegistryStore;
  readonly piResourceService: PiResourceService;
  readonly piSessionService: PiSessionService;
  readonly piAttachmentService?: PiAttachmentService | undefined;
  readonly sourceStructuringService?: SourceStructuringService | undefined;
  readonly workingContextService: WorkingContextService;
  readonly artifactService: ArtifactService;
  readonly artifactApplyCoordinator?: ArtifactApplyCoordinator | undefined;
  readonly draftReplanService: DraftReplanService;
  readonly chapterAuditService: ChapterAuditService;
  readonly adversarialCriticService?: AdversarialCriticService | undefined;
  readonly chapterConsolidationService?: ChapterConsolidationService | undefined;
  readonly wikiThreadCompilerService?: WikiThreadCompilerService | undefined;
  readonly logger: RuntimeLogger;
  readonly startTime: number;
}




export class CommandDispatcher {
  readonly #ctx: CommandDispatcherContext;

  constructor(ctx: CommandDispatcherContext) {
    this.#ctx = ctx;
  }

  async getHealth(): Promise<RuntimeHealth> {
    const activeProfile = await this.#ctx.settings.getActiveProfile();
    const authorityStatus = this.#ctx.authorityConfig.getStatus();
    const reasons: RuntimeHealth["reasons"][number][] = [];
    if (!authorityStatus.ready) reasons.push("AUTHORITY_NOT_READY");
    if (!activeProfile) reasons.push("MODEL_PROFILE_MISSING");
    if (activeProfile && !activeProfile.isEnabled) reasons.push("MODEL_PROFILE_DISABLED");
    if (activeProfile && !activeProfile.baseUrl) reasons.push("MODEL_ENDPOINT_INVALID");
    if (activeProfile && !activeProfile.hasCredential && !isLoopbackModelEndpoint(activeProfile.baseUrl)) {
      reasons.push("MODEL_CREDENTIAL_MISSING");
    }
    const modelConfigured = Boolean(activeProfile && activeProfile.isEnabled && activeProfile.baseUrl && (activeProfile.hasCredential || isLoopbackModelEndpoint(activeProfile.baseUrl)));
    const status = !authorityStatus.ready ? "UNHEALTHY" : reasons.length ? "DEGRADED" : "HEALTHY";

    return {
      status,
      dbConnected: true,
      authorityReady: authorityStatus.ready,
      modelConfigured,
      activeProfileId: activeProfile?.id ?? null,
      reasons,
      version: "0.1.0",
      uptimeSeconds: Math.floor((Date.now() - this.#ctx.startTime) / 1000)
    };
  }

  async executeCommand(envelope: CommandEnvelope, actor: Actor): Promise<CommandResponse> {
    const { commandId, payload } = envelope;

    try {
      const data = await this.#dispatchCommand(payload, actor, commandId);
      this.#ctx.logger.info("RUNTIME", "RUNTIME_COMMAND_SUCCEEDED", `Command ${payload.command} succeeded`, { requestId: commandId, safePayload: { command: payload.command } });
      return { commandId, success: true, data };
    } catch (err) {
      if (err instanceof NarrativeAuthorityError) {
        this.#ctx.logger.error("RUNTIME", "RUNTIME_COMMAND_REJECTED", err.message, { requestId: commandId, safePayload: { command: payload.command, code: err.code } });
        return {
          commandId,
          success: false,
          error: { code: err.code, message: err.message, details: err.details }
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      this.#ctx.logger.error("RUNTIME", "RUNTIME_COMMAND_FAILED", message, { requestId: commandId, safePayload: { command: payload.command } });
      return {
        commandId,
        success: false,
        error: { code: "INTERNAL_ERROR", message }
      };
    }
  }

  async executeQuery(envelope: QueryEnvelope): Promise<QueryResponse> {
    const { payload } = envelope;

    try {
      const data = await this.#dispatchQuery(payload);
      return { success: true, data };
    } catch (err) {
      if (err instanceof NarrativeAuthorityError) {
        this.#ctx.logger.error("RUNTIME", "RUNTIME_QUERY_REJECTED", err.message, { requestId: envelope.queryId, safePayload: { query: payload.query, code: err.code } });
        return {
          success: false,
          error: { code: err.code, message: err.message, details: err.details }
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      this.#ctx.logger.error("RUNTIME", "RUNTIME_QUERY_FAILED", message, { requestId: envelope.queryId, safePayload: { query: payload.query } });
      return {
        success: false,
        error: { code: "INTERNAL_ERROR", message }
      };
    }
  }

  async #dispatchCommand(cmd: RuntimeCommand, actor: Actor, requestId: string): Promise<unknown> {
    switch (cmd.command) {
      case "PROJECT_CREATE":
        return this.#ctx.directory.createProject(requestId, cmd.name, cmd.defaultBranchName);
      case "PROJECT_METADATA_UPDATE":
        this.#ctx.projectAssets.assertProjectOwnsCover(cmd.metadata.projectId, cmd.metadata.coverAssetRef);
        return this.#ctx.directory.updateProjectMetadata(cmd.metadata);
      case "PROJECT_REGISTER":
        return this.#ctx.directory.registerProject(cmd.projectId, cmd.name);
      case "BRANCH_REGISTER":
        return this.#ctx.directory.registerBranch({
          projectId: cmd.projectId, branchId: cmd.branchId, name: cmd.name,
          ...(cmd.isDefault === undefined ? {} : { isDefault: cmd.isDefault })
        });
      case "CHAPTER_REGISTER":
        return this.#ctx.directory.registerChapter({
          ...cmd.scope, title: cmd.title,
          ...(cmd.narrativeOrder === undefined ? {} : { narrativeOrder: cmd.narrativeOrder })
        });
      case "CHAPTER_CREATE":
        return this.#ctx.directory.createChapter(requestId, {
          ...cmd.scope, title: cmd.title,
          ...(cmd.narrativeOrder === undefined ? {} : { narrativeOrder: cmd.narrativeOrder })
        });
      case "LEGACY_MAPPING_PUT":
        return this.#ctx.directory.putLegacyMapping(cmd.mapping);

      // --- Draft & Source ---
      case "DRAFT_SAVE": {
        const opId = requestId;
        const saved = cmd.expectedDraftVersion > 0
          ? this.#ctx.kernel.updateWorkingDraft({
              ...cmd.scope,
              title: cmd.title,
              content: cmd.content,
              ...(cmd.editorDocument === undefined ? {} : { editorDocument: cmd.editorDocument }),
              ...(cmd.documentFormatVersion === undefined ? {} : { documentFormatVersion: cmd.documentFormatVersion }),
              expectedDraftVersion: cmd.expectedDraftVersion,
              authoringState: cmd.authoringState ?? "IN_PROGRESS",
              actor,
              operationId: opId
            })
          : (() => {
              const created = this.#ctx.kernel.createWorkingDraft({
                ...cmd.scope,
                title: cmd.title,
                content: cmd.content,
                ...(cmd.editorDocument === undefined ? {} : { editorDocument: cmd.editorDocument }),
                ...(cmd.documentFormatVersion === undefined ? {} : { documentFormatVersion: cmd.documentFormatVersion }),
                authoringState: cmd.authoringState ?? "IN_PROGRESS",
                origin: cmd.origin ?? "user",
                actor,
                operationId: opId
              });
              if (created.draftVersion > 1 || (created.content !== cmd.content && cmd.content !== "")) {
                throw new NarrativeAuthorityError("STALE_DRAFT", "Working draft already exists", {
                  expectedDraftVersion: 0,
                  actualDraftVersion: created.draftVersion
                });
              }
              return created;
            })();
        if (cmd.title && cmd.title.trim()) {
          try {
            this.#ctx.directory.updateChapterTitle(cmd.scope, cmd.title);
          } catch {
            // Non-fatal: directory title sync is best-effort
          }
        }
        try {
          this.#ctx.kernel.novelGraph.indexChapterParagraphs(
            { projectId: cmd.scope.projectId, branchId: cmd.scope.branchId },
            cmd.scope.chapterId,
            { includeDraftOverlay: true, chapterTitle: saved.title }
          );
        } catch {
          // Non-fatal NovelGraph paragraph reindex
        }
        return saved;
      }

      case "SOURCE_SUBMIT": {
        const opId = requestId;
        const currentDraft = this.#ctx.kernel.getWorkingDraft(cmd.scope);
        if (cmd.expectedDraftVersion !== undefined && currentDraft && currentDraft.draftVersion !== cmd.expectedDraftVersion) {
          throw new NarrativeAuthorityError("STALE_DRAFT", `Draft version mismatch: expected ${cmd.expectedDraftVersion}, found ${currentDraft.draftVersion}`, {
            expectedDraftVersion: cmd.expectedDraftVersion,
            actualDraftVersion: currentDraft.draftVersion
          });
        }
        if (cmd.expectedContentHash && currentDraft) {
          const actualHash = createHash("sha256").update(currentDraft.content).digest("hex");
          if (actualHash !== cmd.expectedContentHash) {
            throw new NarrativeAuthorityError("STALE_DRAFT", "Draft content hash mismatch between editor and persisted draft");
          }
        }
        const sourceRev = this.#ctx.kernel.submitSourceRevision({
          ...cmd.scope,
          actor,
          operationId: opId
        });
        try {
          this.#ctx.reviewService.registerReviewItem({
            id: `rev-src-${sourceRev.id}`,
            type: "MANUSCRIPT_SOURCE",
            targetId: sourceRev.id,
            scope: cmd.scope,
            baseRevisionId: sourceRev.parentRevisionId ?? null,
            operationId: opId,
            sourceActor: actor,
            sourceRole: "WRITER",
            title: `Chapter ${cmd.scope.chapterId} Manuscript Source`,
            semanticSummary: `Submitted source revision ${sourceRev.id} for Chapter ${cmd.scope.chapterId}`,
            isBlocking: false,
            availableActions: ["ACCEPT", "REJECT"],
            payload: {
              sourceRevisionId: sourceRev.id,
              chapterId: cmd.scope.chapterId,
              ...(cmd.semanticAnalysisRunId ? { semanticAnalysisRunId: cmd.semanticAnalysisRunId } : {}),
              ...(cmd.semanticInterpretationVersion ? { semanticInterpretationVersion: cmd.semanticInterpretationVersion } : {})
            },
            status: "PENDING",
            createdAt: Date.now(),
            updatedAt: Date.now()
          });
        } catch (err) {
          console.error("REGISTER_REVIEW_ITEM_ERROR:", err);
        }
        return sourceRev;
      }

      case "SOURCE_ACCEPT_COMPILE": {
        const result = await this.#ctx.authoringService.acceptSourceAndCompile({
          scope: cmd.scope,
          sourceRevisionId: cmd.sourceRevisionId,
          actor,
          autoActivate: cmd.autoActivate,
          ...(cmd.semanticAnalysisRunId ? { semanticAnalysisRunId: cmd.semanticAnalysisRunId } : {}),
          ...(cmd.semanticInterpretationVersion ? { semanticInterpretationVersion: cmd.semanticInterpretationVersion } : {})
        });
        return {
          operationId: result.operationId,
          acceptedSourceRevision: result.acceptedSourceRevision,
          compileResult: result.proposal ?? null,
          activatedRevision: result.activatedRevision ?? null,
          stage: result.stage,
          failureReason: result.failureReason
        };
      }

      case "DESIGN_PROPOSE": {
        const proposal = this.#ctx.kernel.design.proposeDesignChange({
          ...cmd.scope,
          baseRevisionId: cmd.changeSet.baseRevisionId,
          changeSet: cmd.changeSet,
          actor,
          operationId: requestId
        }).proposal;
        this.#ctx.reviewService.registerReviewItem({
          id: proposal.id, type: "DESIGN_PROPOSAL", targetId: proposal.id, scope: cmd.scope,
          baseRevisionId: proposal.baseRevisionId, operationId: requestId, sourceActor: actor, sourceRole: "ARCHITECT",
          title: "Design Proposal", semanticSummary: `Design proposal ${proposal.id}`, isBlocking: false,
          availableActions: ["ACCEPT", "REJECT"], payload: { proposalId: proposal.id }, status: "PENDING", createdAt: proposal.createdAt, updatedAt: proposal.createdAt
        });
        return proposal;
      }

      case "DESIGN_ACCEPT": {
        return this.#ctx.kernel.design.acceptDesignProposal({
          proposalId: cmd.proposalId,
          actor,
          operationId: requestId,
          expectedCurrentRevisionId: cmd.expectedCurrentRevisionId
        });
      }

      case "PLAN_PROPOSE": {
        const proposal = this.#ctx.kernel.plan.proposePlanChange({
          ...cmd.scope,
          baseRevisionId: cmd.changeSet.baseRevisionId,
          changeSet: cmd.changeSet,
          actor,
          operationId: requestId
        }).proposal;
        this.#ctx.reviewService.registerReviewItem({
          id: proposal.id, type: "PLAN_PROPOSAL", targetId: proposal.id, scope: cmd.scope,
          baseRevisionId: proposal.baseRevisionId, operationId: requestId, sourceActor: actor, sourceRole: "PLANNER",
          title: "Plan Proposal", semanticSummary: `Plan proposal ${proposal.id}`, isBlocking: false,
          availableActions: ["ACCEPT", "REJECT"], payload: { proposalId: proposal.id }, status: "PENDING", createdAt: proposal.createdAt, updatedAt: proposal.createdAt
        });
        return proposal;
      }

      case "PLAN_ACCEPT": {
        return this.#ctx.kernel.plan.acceptPlanProposal({
          proposalId: cmd.proposalId,
          actor,
          operationId: requestId,
          expectedCurrentRevisionId: cmd.expectedCurrentRevisionId
        });
      }

      // --- Operations & Agents ---
      case "AGENT_RUN_TASK": {
        validateAgentOperation(cmd.operationType, cmd.role, cmd.executionMode);
        const modelProvider = await this.#ctx.providerFactory.getProvider(cmd.modelProfileId);
        const opId = cmd.idempotencyKey ?? `op-${Date.now()}`;

        const operationTaskTemplateMap: Partial<Record<NarrativeAgentOperationType, string>> = {
          PLANNER_PROPOSE_PLAN_CHANGE: "planner.propose_plan_change",
          PLANNER_PROPOSE_CHAPTER_CONTRACT: "planner.propose_chapter_contract",
          PLANNER_REPLAN_AFFECTED_REGION: "planner.replan_affected_region",
          ARCHITECT_PROPOSE_DESIGN_CHANGE: "architect.propose_design_change",
          ARCHITECT_ANALYZE_DESIGN_CONFLICT: "architect.analyze_design_conflict"
        };
        const taskTemplateKey = cmd.operationType ? operationTaskTemplateMap[cmd.operationType] : undefined;
        const promptBundle = this.#ctx.promptStore.resolveBundle(cmd.role, taskTemplateKey);
        const result = await this.#ctx.runner.runAgentOperation({
          operationId: opId,
          projectId: cmd.scope.projectId,
          branchId: cmd.scope.branchId,
          taskType: "agent_task",
          role: cmd.role,
          operationType: cmd.operationType,
          executionMode: cmd.executionMode,
          actor,
          taskDescription: cmd.task,
          boundaryChapterId: cmd.boundaryChapterId,
          chapterId: cmd.boundaryChapterId,
          povCharacterEntityId: cmd.povCharacterEntityId,
          idempotencyKey: cmd.idempotencyKey ?? opId,
          requiresReviewGate: cmd.requiresReviewGate,
          candidateOnly: cmd.candidateOnly,
          resolvedPromptBundle: promptBundle,
          modelProvider
        });
        this.#ctx.promptStore.saveOperationProvenance({ operationId: result.operation.operationId, modelProfileId: cmd.modelProfileId, providerId: modelProvider.providerId, modelId: modelProvider.modelId, bundle: promptBundle, contextFingerprint: result.agentResult?.contextPackage?.requestId ?? null });
        return result;
      }

      case "WORKFLOW_START": {
        return this.#ctx.workflowEngine.startWorkflow({
          workflowId: cmd.workflowId ?? `wf-${Date.now()}`,
          workflowType: cmd.workflowType,
          scope: cmd.scope,
          actor,
          ...(cmd.customDefinition ? { customDefinition: cmd.customDefinition } : {})
        });
      }

      case "WORKFLOW_RESUME": {
        return this.#ctx.workflowEngine.resumeWorkflow(
          cmd.workflowId,
          undefined,
          cmd.customDefinition ? cmd.customDefinition : undefined
        );
      }

      case "OPERATION_PAUSE": {
        return this.#ctx.manager.pauseOperation(cmd.operationId);
      }

      case "OPERATION_RESUME": {
        return this.#ctx.manager.resumeOperation(cmd.operationId);
      }

      case "OPERATION_CANCEL": {
        return this.#ctx.manager.cancelOperation(cmd.operationId, cmd.reason);
      }

      // --- Reviews ---
      case "REVIEW_ACCEPT": {
        return this.#ctx.reviewService.acceptReviewItem({
          itemId: cmd.itemId,
          actor,
          ...(cmd.decisionOperationId ? { decisionOperationId: cmd.decisionOperationId } : {})
        });
      }

      case "REVIEW_REJECT": {
        return this.#ctx.reviewService.rejectReviewItem({
          itemId: cmd.itemId,
          actor,
          reason: cmd.reason
        });
      }

      case "REVIEW_RESOLVE_FINDING": {
        // The authenticated session actor is authoritative.  The resolution
        // payload is user input and must not be allowed to overwrite the
        // provenance identity recorded by ReviewService/Kernel.
        return this.#ctx.reviewService.resolveFinding({
          ...cmd.resolution,
          actor
        });
      }

      // --- Settings & Profiles ---
      case "PROFILE_SAVE": {
        return this.#ctx.settings.saveProfile(cmd.profile);
      }

      case "PROFILE_DELETE": {
        return this.#ctx.settings.deleteProfile(cmd.profileId);
      }

      case "PROFILE_SET_ACTIVE": {
        return this.#ctx.settings.setActiveProfile(cmd.profileId);
      }

      case "PROFILE_TEST_CONNECTION": {
        return this.#ctx.providerFactory.testConnection(cmd.profileId);
      }

      case "PROFILE_IMAGE_GENERATE": {
        return this.#ctx.providerFactory.generateImage({
          prompt: cmd.prompt,
          ...(cmd.profileId ? { profileId: cmd.profileId } : {}),
          ...(cmd.size ? { size: cmd.size } : {}),
          ...(cmd.quality ? { quality: cmd.quality } : {})
        });
      }

      case "PROMPT_REVISION_CREATE":
        return this.#ctx.promptStore.createRevision({ promptKey: cmd.promptKey, layerKind: cmd.layerKind, ...(cmd.role !== undefined ? { role: cmd.role } : {}), content: cmd.content, ...(cmd.parentRevisionId !== undefined ? { parentRevisionId: cmd.parentRevisionId } : {}), createdBy: actor });
      case "PROMPT_REVISION_ACTIVATE": return this.#ctx.promptStore.activate(cmd.promptRevisionId);
      case "PROMPT_REVISION_ARCHIVE": return this.#ctx.promptStore.archive(cmd.promptRevisionId);
      case "PROMPT_RESTORE_DEFAULT": return this.#ctx.promptStore.restoreDefault(cmd.promptKey);

      // --- Pi Session Commands (Wave 05) ---
      case "PI_SESSION_CREATE": {
        return this.#ctx.piSessionService.createSession({
          projectId: cmd.projectId,
          branchId: cmd.branchId,
          title: cmd.title,
          defaultRole: cmd.defaultRole as any,
          modelProfileId: cmd.modelProfileId
        });
      }

      case "PI_SESSION_SEND": {
        return this.#ctx.piSessionService.send({
          sessionId: cmd.sessionId,
          text: cmd.text,
          role: cmd.role as any,
          ...(cmd.modelProfileId ? { modelProfileId: cmd.modelProfileId } : {}),
          clientId: cmd.clientId,
          workingContextSnapshotId: cmd.workingContextSnapshotId,
          contextChapterId: cmd.contextChapterId,
          intent: cmd.intent,
          taskMode: cmd.taskMode,
          resumeTaskId: cmd.resumeTaskId,
          attachmentIds: cmd.attachmentIds,
          selectedSkillId: cmd.selectedSkillId,
          includeDraftOverlay: cmd.includeDraftOverlay,
          pinnedWikiIds: cmd.pinnedWikiIds,
          pinnedThreadIds: cmd.pinnedThreadIds,
          ...(cmd.expectedBeatCard ? { expectedBeatCard: cmd.expectedBeatCard } : {})
        });
      }

      case "PI_SESSION_ABORT": {
        await this.#ctx.piSessionService.abort(cmd.sessionId);
        return { success: true };
      }

      case "PI_SESSION_FORK": {
        return this.#ctx.piSessionService.fork(cmd.sessionId, cmd.newTitle);
      }

      case "PI_SESSION_CLOSE": {
        await this.#ctx.piSessionService.close(cmd.sessionId);
        return { success: true };
      }

      case "PI_SESSION_COMPACT": {
        await this.#ctx.piSessionService.compact(cmd.sessionId, cmd.customInstructions);
        return { success: true };
      }

      case "PI_SESSION_ACQUIRE_WRITER": {
        return this.#ctx.piSessionService.acquireWriterLease(cmd.sessionId, cmd.clientId);
      }

      case "PI_SESSION_RELEASE_WRITER": {
        return { success: this.#ctx.piSessionService.releaseWriterLease(cmd.sessionId, cmd.clientId) };
      }

      case "PI_RESOURCE_RELOAD": {
        this.#ctx.piSessionService.reloadResources();
        return { success: true };
      }

      case "PI_SKILL_SAVE": {
        this.#ctx.piSessionService.assertResourceReloadIdle();
        const saved = this.#ctx.piResourceService.saveSkill(cmd.input);
        this.#ctx.piSessionService.reloadResources();
        return saved;
      }

      case "PI_SKILL_DELETE": {
        this.#ctx.piSessionService.assertResourceReloadIdle();
        const deleted = this.#ctx.piResourceService.deleteSkill(cmd.input);
        this.#ctx.piSessionService.reloadResources();
        return deleted;
      }

      case "PI_SKILL_TOGGLE": {
        this.#ctx.piSessionService.assertResourceReloadIdle();
        const toggled = this.#ctx.piResourceService.toggleSkill(cmd.input);
        this.#ctx.piSessionService.reloadResources();
        return toggled;
      }

      case "PI_MCP_SERVER_SAVE": {
        return this.#ctx.piResourceService.saveMcpServer(cmd.server);
      }

      case "PI_MCP_SERVER_DELETE": {
        return this.#ctx.piResourceService.deleteMcpServer(cmd.id);
      }

      case "PI_MCP_SERVER_TOGGLE": {
        return this.#ctx.piResourceService.toggleMcpServer(cmd.id, cmd.enabled);
      }

      case "PI_MCP_SERVER_TEST": {
        return await this.#ctx.piResourceService.testMcpServer(cmd.id);
      }

      // --- Working Context & Artifact Commands (Wave 05 - W5-L02) ---
      case "WORKING_CONTEXT_SNAPSHOT_PUT": {
        return this.#ctx.workingContextService.putSnapshot(cmd.snapshot);
      }

      case "ARTIFACT_CREATE": {
        return this.#ctx.artifactService.createArtifact(cmd.artifact);
      }

      case "ARTIFACT_STATE_UPDATE": {
        return this.#ctx.artifactService.updateArtifactState(cmd.artifactId, cmd.state);
      }

      case "ARTIFACT_PREPARE_APPLY": {
        return this.#ctx.artifactApplyCoordinator
          ? this.#ctx.artifactApplyCoordinator.prepare(cmd.artifactId, cmd.expectedWorkingVersion, cmd.selectedChanges)
          : this.#ctx.artifactService.prepareArtifactApply(cmd.artifactId, cmd.expectedWorkingVersion, cmd.selectedChanges);
      }
      case "ARTIFACT_SAVE_APPLY_RESULT": {
        return this.#ctx.artifactApplyCoordinator
          ? this.#ctx.artifactApplyCoordinator.saveResult(cmd.applyId, cmd.resultDTO, cmd.expectedWorkingVersion)
          : this.#ctx.artifactService.saveApplyResult(cmd.applyId, cmd.resultDTO, cmd.expectedWorkingVersion);
      }
      case "ARTIFACT_ACK_APPLY": {
        return this.#ctx.artifactApplyCoordinator
          ? this.#ctx.artifactApplyCoordinator.ack(cmd.applyId, cmd.receiptId, cmd.resultSnapshotId, cmd.resultWorkingVersion, cmd.resultContentHash)
          : this.#ctx.artifactService.ackArtifactApply(cmd.applyId, cmd.receiptId, cmd.resultSnapshotId, cmd.resultWorkingVersion, cmd.resultContentHash);
      }
      case "ARTIFACT_FAIL_APPLY": {
        return this.#ctx.artifactApplyCoordinator
          ? this.#ctx.artifactApplyCoordinator.fail(cmd.applyId, cmd.message)
          : this.#ctx.artifactService.failArtifactApply(cmd.applyId, cmd.message);
      }
      case "CHAPTER_AUDIT_RUN": {
        const snapshot = this.#ctx.workingContextService.getSnapshot(cmd.request.draftSnapshotId, cmd.request.projectId);
        if (!snapshot) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", `Working Context snapshot '${cmd.request.draftSnapshotId}' not found.`);
        return cmd.request.mode === "FAST"
          ? this.#ctx.chapterAuditService.run(cmd.request, cmd.modelProfileId)
          : this.#ctx.piSessionService.runChapterAudit(cmd.request, cmd.modelProfileId, cmd.executionSessionId, cmd.clientId);
      }
      case "SEMANTIC_OVERRIDE_PUT": {
        if (actor.kind !== "user") throw new NarrativeAuthorityError("PERMISSION_DENIED", "Semantic corrections require a human author");
        if (cmd.override.sourceSpan.contentHash !== cmd.override.sourceContentHash || cmd.override.sourceSpan.endOffset <= cmd.override.sourceSpan.startOffset) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Semantic correction must bind a non-empty span to the same source content hash.");
        }
        const expectedFingerprint = this.#ctx.kernel.semantic.candidateFingerprint(
          cmd.override.candidateKind, cmd.override.sourceSpan, cmd.override.candidateId ?? undefined
        );
        if (cmd.override.candidateFingerprint !== expectedFingerprint) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Semantic correction candidate identity does not match the server-derived source fingerprint.");
        }
        if (!cmd.override.analysisRunId || !cmd.override.candidateId || !cmd.override.interpretationVersion) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Semantic correction must reference its persisted analysis run, candidate and interpretation version.");
        }
        const analysisRun = this.#ctx.kernel.getReadBoundary().getChapterAuditRun?.(cmd.override.analysisRunId);
        if (!analysisRun || analysisRun.projectId !== cmd.override.projectId || analysisRun.branchId !== cmd.override.branchId || analysisRun.report.sourceTextHash !== cmd.override.sourceContentHash) {
          throw new NarrativeAuthorityError("STALE_REVISION", "Semantic correction does not match a persisted analysis run in the same scope and content version.");
        }
        const expectedInterpretationVersion = `${analysisRun.report.interpretation.schemaVersion}:${analysisRun.report.interpretation.recipeVersion}`;
        if (cmd.override.interpretationVersion !== expectedInterpretationVersion) {
          throw new NarrativeAuthorityError("STALE_REVISION", "Semantic correction interpretation version is stale.");
        }
        const interpretation = analysisRun.report.interpretation;
        let candidate: unknown;
        let candidateSpan: (typeof cmd.override.sourceSpan) | undefined;
        if (cmd.override.candidateKind === "ENTITY") {
          const entityCandidate = interpretation.entities.find((item) => item.candidateId === cmd.override.candidateId);
          candidate = entityCandidate;
          candidateSpan = entityCandidate?.sourceSpan;
        } else if (cmd.override.candidateKind === "CLAIM") {
          const claimCandidate = interpretation.claims.find((item) => item.id === cmd.override.candidateId);
          candidate = claimCandidate;
          candidateSpan = claimCandidate?.sourceSpans[0];
        } else if (cmd.override.candidateKind === "EVENT") {
          const eventCandidate = interpretation.events.find((item) => item.eventId === cmd.override.candidateId);
          candidate = eventCandidate;
          candidateSpan = eventCandidate?.sourceSpans[0];
        } else {
          const knowledgeCandidate = interpretation.knowledgeChanges.find((item) => item.candidateId === cmd.override.candidateId || item.propositionId === cmd.override.candidateId);
          candidate = knowledgeCandidate;
          candidateSpan = knowledgeCandidate?.sourceSpans[0];
        }
        if (!candidate || !candidateSpan || candidateSpan.startOffset !== cmd.override.sourceSpan.startOffset || candidateSpan.endOffset !== cmd.override.sourceSpan.endOffset) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "Semantic correction candidate is not present in the referenced analysis interpretation.");
        }
        const correction = cmd.override.correction as Record<string, unknown>;
        if (cmd.override.candidateKind === "ENTITY" && (!correction.resolution || typeof correction.resolution !== "object")) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "ENTITY corrections must provide a typed resolution.");
        }
        if ((cmd.override.candidateKind === "CLAIM" || cmd.override.candidateKind === "EVENT") && (!correction.assertion || typeof correction.assertion !== "object")) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "CLAIM/EVENT corrections must provide an assertion context.");
        }
        if (cmd.override.candidateKind === "KNOWLEDGE" && (!['UNKNOWN', 'SUSPECTS', 'BELIEVES', 'KNOWS', 'MISUNDERSTANDS'].includes(String(correction.toState)))) {
          throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "KNOWLEDGE corrections must provide a valid epistemic state.");
        }
        if (cmd.override.candidateKind === "ENTITY") {
          const entityId = (correction.resolution as Record<string, unknown>).entityId;
          const entity = typeof entityId === "string" ? this.#ctx.kernel.getReadBoundary().getEntity(entityId) : null;
          if (!entity || entity.projectId !== cmd.override.projectId || entity.branchId !== cmd.override.branchId) {
            throw new NarrativeAuthorityError("INVALID_STRUCTURED_OUTPUT", "ENTITY correction must resolve to an entity in the bound scope.");
          }
        }
        const persistedOverride = { ...cmd.override, overrideId: randomUUID(), createdAt: Date.now() };
        this.#ctx.kernel.semantic.setOverride(persistedOverride);
        return persistedOverride;
      }
      case "DRAFT_REPLAN_PROPOSE": {
        return this.#ctx.draftReplanService.propose({
          auditId: cmd.auditId,
          sessionId: cmd.sessionId,
          actor,
          ...(cmd.modelProfileId ? { modelProfileId: cmd.modelProfileId } : {}),
          ...(cmd.idempotencyKey ? { idempotencyKey: cmd.idempotencyKey } : {})
        });
      }

      case "KNOWLEDGE_CANDIDATE_DECIDE": {
        return this.#ctx.kernel.semantic.decideKnowledge(cmd.decision, actor);
      }

      // --- Retrieval Index Commands (Wave 05 - W5-L05) ---
      case "NARRATIVE_SEARCH_REBUILD": {
        return this.#ctx.kernel.rebuildSearchIndex(cmd.scope, cmd.namespace);
      }

      // --- Derived Narrative Graph Commands (Wave 05 - W5-L06) ---
      case "NARRATIVE_GRAPH_REBUILD": {
        return this.#ctx.kernel.rebuildGraph(cmd.scope);
      }

      // --- Pi Attachment & Structuring Commands (Wave 05 / Loom) ---
      case "ATTACHMENT_CREATE": {
        if (!this.#ctx.piAttachmentService) {
          throw new NarrativeAuthorityError("SERVICE_UNAVAILABLE", "PiAttachmentService is not configured");
        }
        return this.#ctx.piAttachmentService.createAttachment(cmd.input);
      }
      case "ATTACHMENT_DELETE": {
        if (!this.#ctx.piAttachmentService) {
          throw new NarrativeAuthorityError("SERVICE_UNAVAILABLE", "PiAttachmentService is not configured");
        }
        return { success: this.#ctx.piAttachmentService.deleteAttachment(cmd.attachmentId) };
      }
      case "ATTACHMENT_SAVE_WORKSPACE": {
        const attachment = this.#ctx.piAttachmentService?.getAttachment(cmd.attachmentId);
        if (!attachment || attachment.deletedAt || attachment.projectId !== cmd.scope.projectId ||
          attachment.branchId !== cmd.scope.branchId) {
          throw new NarrativeAuthorityError("ACCESS_DENIED", "Attachment is not available in the target project and branch.");
        }
        return this.#ctx.kernel.createWorkspaceArtifact({
          projectId: cmd.scope.projectId, branchId: cmd.scope.branchId,
          type: "AUTHOR_NOTE", title: attachment.fileName,
          content: attachment.normalizedContent, state: "DRAFT",
          tags: ["attachment", `source:${attachment.attachmentId}`],
          actor, operationId: `attachment-workspace-${attachment.attachmentId}`
        });
      }
      case "SOURCE_STRUCTURE_EXTRACT": {
        if (!this.#ctx.sourceStructuringService) {
          throw new NarrativeAuthorityError("SERVICE_UNAVAILABLE", "SourceStructuringService is not configured");
        }
        return this.#ctx.sourceStructuringService.structureSource({
          scope: cmd.scope,
          recipe: cmd.recipe,
          sourceId: cmd.sourceId,
          content: cmd.content,
          discussionTurns: cmd.discussionTurns
        });
      }
      case "SEMANTIC_REEVALUATE": {
        const latestRun = this.#ctx.kernel.listChapterAuditRuns(cmd.scope, cmd.chapterId)[0];
        if (!latestRun) {
          throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", `Chapter audit run not found for chapter ${cmd.chapterId}`);
        }
        const snapshot = this.#ctx.workingContextService.getSnapshot(latestRun.report.request.draftSnapshotId, cmd.scope.projectId);
        if (!snapshot || snapshot.branchId !== cmd.scope.branchId || snapshot.contentHash !== latestRun.report.request.draftContentHash) {
          throw new NarrativeAuthorityError("STALE_REVISION", "Original audit input is unavailable or changed.");
        }
        const content = typeof snapshot.structuredState.content === "string"
          ? snapshot.structuredState.content
          : typeof (snapshot.structuredState.chapterDraft as { content?: unknown } | undefined)?.content === "string"
            ? (snapshot.structuredState.chapterDraft as { content: string }).content
            : "";
        return this.#ctx.kernel.semantic.reevaluateAudit(
          latestRun.report.request,
          latestRun.report.interpretation,
          content
        );
      }

      // --- Temporal Wiki & Story Ledger Commands (Wave 06 - W6-L01) ---
      case "TEMPORAL_WIKI_UPSERT": {
        return this.#ctx.kernel.upsertTemporalWikiEntry(cmd.input);
      }
      case "TEMPORAL_WIKI_DELETE": {
        this.#ctx.kernel.deleteTemporalWikiEntry(cmd.entryId);
        return { success: true };
      }
      case "WIKI_PROGRESSION_APPEND": {
        return this.#ctx.kernel.appendWikiProgression(cmd.entryId, cmd.scope, cmd.input);
      }
      case "CHAPTER_CONSOLIDATE_DRAFT": {
        const svc = this.#ctx.chapterConsolidationService
          ?? new ChapterConsolidationService(this.#ctx.kernel, this.#ctx.providerFactory);
        return svc.consolidateDraft(cmd.scope, cmd.chapterId, cmd.modelProfileId, "DRAFT", cmd.operationId, {
          ...(cmd.expectedDraftVersion !== undefined ? { expectedDraftVersion: cmd.expectedDraftVersion } : {}),
          ...(cmd.expectedContentHash !== undefined ? { expectedContentHash: cmd.expectedContentHash } : {})
        });
      }
      case "CHAPTER_LOCK_CANON_DIGEST": {
        const svc = this.#ctx.chapterConsolidationService
          ?? new ChapterConsolidationService(this.#ctx.kernel, this.#ctx.providerFactory);
        return svc.lockCanonDigest(cmd.scope, cmd.chapterId, cmd.modelProfileId, cmd.operationId);
      }

      // --- Novel DeepWiki Thread Commands (Wave 07 - W7-L01) ---
      case "WIKI_THREAD_UPSERT": {
        return this.#ctx.kernel.upsertWikiThreadPage(cmd.input);
      }
      case "WIKI_THREAD_DELETE": {
        this.#ctx.kernel.deleteWikiThreadPage(cmd.threadId);
        return { success: true };
      }
      case "WIKI_THREAD_DISCOVER": {
        const svc = this.#ctx.wikiThreadCompilerService
          ?? new WikiThreadCompilerService(this.#ctx.kernel, this.#ctx.providerFactory);
        return svc.discoverThreads(cmd.scope, {
          ...(cmd.modelProfileId ? { modelProfileId: cmd.modelProfileId } : {}),
          ...(cmd.autoCreate !== undefined ? { autoCreate: cmd.autoCreate } : {})
        });
      }
      case "WIKI_THREAD_COMPILE": {
        const svc = this.#ctx.wikiThreadCompilerService
          ?? new WikiThreadCompilerService(this.#ctx.kernel, this.#ctx.providerFactory);
        return svc.compileThread(cmd.scope, cmd.threadId, {
          ...(cmd.modelProfileId ? { modelProfileId: cmd.modelProfileId } : {}),
          ...(cmd.includeDraftOverlay !== undefined ? { includeDraftOverlay: cmd.includeDraftOverlay } : {})
        });
      }
      // --- Wave 8: NovelGraph Live-State Manual Override ---
      case "LIVE_STATE_OVERRIDE_PUT": {
        return this.#ctx.kernel.saveManualStateOverrides(
          cmd.scope,
          cmd.chapterId,
          cmd.patches,
          cmd.manualResolvedLoopIds
        );
      }
      // --- Wave 9: Entity Proposal Inbox, Hook Ledger Overrides & Rolling Beat Card ---
      case "WIKI_PROPOSAL_DECIDE": {
        if (
          (cmd.input.action === "ACCEPT" || cmd.input.action === "MERGE_ALIAS") &&
          !cmd.input.evidenceId
        ) {
          throw new NarrativeAuthorityError(
            "PROPOSAL_EVIDENCE_IDENTITY_REQUIRED",
            "[PROPOSAL_EVIDENCE_IDENTITY_REQUIRED] 确认提案前必须绑定当前展示的证据标识（evidenceId），请刷新提案列表后重试。"
          );
        }
        return this.#ctx.kernel.decideWikiProposal(cmd.input);
      }
      case "OPEN_LOOP_STATUS_SET": {
        return this.#ctx.kernel.setOpenLoopOverride(cmd.scope, cmd.loopId, cmd.status, {
          ...(cmd.effectiveChapterOrder !== undefined ? { effectiveChapterOrder: cmd.effectiveChapterOrder } : {}),
          ...(cmd.resolvedChapterOrder !== undefined ? { resolvedChapterOrder: cmd.resolvedChapterOrder } : {}),
          ...(cmd.note !== undefined ? { note: cmd.note } : {})
        });
      }
      case "CHAPTER_BEAT_CARD_SAVE": {
        return this.#ctx.kernel.saveChapterBeatCard(cmd.input);
      }
      case "CHAPTER_BEAT_DRIFT_CHECK": {
        const svc = this.#ctx.chapterConsolidationService
          ?? new ChapterConsolidationService(this.#ctx.kernel, this.#ctx.providerFactory);
        return svc.checkBeatCardDrift(cmd.scope, cmd.chapterId, cmd.modelProfileId, {
          ...(cmd.expectedDraftVersion !== undefined ? { expectedDraftVersion: cmd.expectedDraftVersion } : {}),
          ...(cmd.expectedCardVersion !== undefined ? { expectedCardVersion: cmd.expectedCardVersion } : {})
        });
      }

      // --- Phase 1-4 Quality Breakthroughs & Role Model Routing Commands ---
      case "CHAPTER_DETERMINISTIC_GATE_CHECK": {
        const includeDraftOverlay = cmd.includeDraftOverlay ?? true;
        const resolved = this.#resolveChapterForQualityCheck(cmd.scope, {
          chapterId: cmd.chapterId,
          chapterOrder: cmd.chapterOrder,
          draftText: cmd.draftText,
          includeDraftOverlay
        });
        const handoff = buildWriterHandoffProjection(this.#ctx.kernel, cmd.scope, {
          ...(resolved.chapterId ? { targetChapterId: resolved.chapterId } : {}),
          targetChapterOrder: resolved.chapterOrder,
          includeDraftOverlay,
          revealSpoilers: true
        });
        const wikiEntries = this.#ctx.kernel.temporalWiki.listEntries({
          ...cmd.scope,
          includeDraftOverlay,
          revealSpoilers: true
        });
        const priorChapterTexts = this.#collectPriorChapterTexts(cmd.scope, resolved.chapterOrder, includeDraftOverlay);
        const gate = runDeterministicChapterGate({
          chapterOrder: resolved.chapterOrder,
          draftText: resolved.draftText,
          liveState: handoff.ledger.liveState,
          wikiEntries,
          previousChapterTailText: handoff.previousChapterTail?.tailText ?? "",
          priorChapterTexts,
          ...(cmd.propAppearanceSpecs ? { propAppearanceSpecs: cmd.propAppearanceSpecs } : {})
        });
        return {
          chapterId: resolved.chapterId,
          chapterOrder: resolved.chapterOrder,
          checkedCharCount: resolved.draftText.length,
          ...gate
        };
      }

      case "CHAPTER_REVIEW_RUN": {
        const includeDraftOverlay = cmd.includeDraftOverlay ?? true;
        const resolved = this.#resolveChapterForQualityCheck(cmd.scope, {
          chapterId: cmd.chapterId,
          chapterOrder: cmd.chapterOrder,
          chapterTitle: cmd.chapterTitle,
          draftText: cmd.draftText,
          includeDraftOverlay
        });
        const priorChapterTexts = this.#collectPriorChapterTexts(cmd.scope, resolved.chapterOrder, includeDraftOverlay);
        const critic = this.#ctx.adversarialCriticService
          ?? new AdversarialCriticService(this.#ctx.kernel, this.#ctx.providerFactory, this.#ctx.piResourceService);
        return critic.reviewChapter({
          scope: cmd.scope,
          ...(resolved.chapterId ? { chapterId: resolved.chapterId } : {}),
          chapterOrder: resolved.chapterOrder,
          chapterTitle: resolved.chapterTitle,
          draftText: resolved.draftText,
          priorChapterTexts,
          includeDraftOverlay,
          ...(cmd.deterministicOnly !== undefined ? { deterministicOnly: cmd.deterministicOnly } : {}),
          ...(cmd.criticModelProfileId ? { criticModelProfileId: cmd.criticModelProfileId } : {}),
          ...(cmd.propAppearanceSpecs ? { propAppearanceSpecs: cmd.propAppearanceSpecs } : {})
        });
      }

      case "CHAPTER_EDITORIAL_PASS": {
        const includeDraftOverlay = cmd.includeDraftOverlay ?? true;
        const resolved = this.#resolveChapterForQualityCheck(cmd.scope, {
          chapterId: cmd.chapterId,
          chapterOrder: cmd.chapterOrder,
          chapterTitle: cmd.chapterTitle,
          draftText: cmd.draftText,
          includeDraftOverlay
        });
        const handoff = buildWriterHandoffProjection(this.#ctx.kernel, cmd.scope, {
          ...(resolved.chapterId ? { targetChapterId: resolved.chapterId } : {}),
          targetChapterOrder: resolved.chapterOrder,
          includeDraftOverlay,
          revealSpoilers: true
        });
        const wikiEntries = this.#ctx.kernel.temporalWiki.listEntries({
          ...cmd.scope,
          includeDraftOverlay,
          revealSpoilers: true
        });
        const priorChapterTexts = this.#collectPriorChapterTexts(cmd.scope, resolved.chapterOrder, includeDraftOverlay);
        const speakerNames = Array.from(
          new Set([
            ...wikiEntries
              .filter((e) => e.category === "CHARACTER")
              .flatMap((e) => [e.title, ...e.aliases]),
            ...(handoff.ledger.liveState?.characterStates ?? []).map((c) => c.name)
          ])
        ).filter((name) => name.trim().length > 0);
        const keyVerbatimQuotes = speakerNames.length > 0
          ? priorChapterTexts.flatMap((ref) =>
              extractKeyVerbatimQuotes(ref.chapterOrder, ref.text, speakerNames)
            )
          : [];
        return runChapterEditorialPass(this.#ctx.providerFactory, {
          chapterOrder: resolved.chapterOrder,
          chapterTitle: resolved.chapterTitle,
          draftText: resolved.draftText,
          ...(cmd.modelProfileId ? { modelProfileId: cmd.modelProfileId } : {}),
          liveState: handoff.ledger.liveState,
          wikiEntries,
          previousChapterTailText: handoff.previousChapterTail?.tailText ?? "",
          priorChapterTexts,
          ...(keyVerbatimQuotes.length > 0 ? { keyVerbatimQuotes } : {}),
          ...(cmd.chapterEditorialNotes ? { chapterEditorialNotes: cmd.chapterEditorialNotes } : {}),
          ...(cmd.targetCharHint ? { targetCharHint: cmd.targetCharHint } : {}),
          ...(cmd.propAppearanceSpecs ? { propAppearanceSpecs: cmd.propAppearanceSpecs } : {})
        });
      }

      case "SETTINGS_ROLE_MODEL_OVERRIDE_SET": {
        return this.#ctx.settings.setRoleModelOverride(cmd.role, cmd.profileId);
      }

      default: {
        const unknown = (cmd as any).command;
        throw new NarrativeAuthorityError("COMMAND_NOT_FOUND", `Unknown command: ${unknown}`);
      }
    }

  }

  async #dispatchQuery(q: RuntimeQuery): Promise<unknown> {
    switch (q.query) {
      case "HEALTH_GET": {
        return this.getHealth();
      }

      case "PROFILES_LIST": {
        return this.#ctx.settings.listProfiles();
      }

      case "PROJECTS_LIST":
        return this.#ctx.directory.listProjects();
      case "PROJECT_SUMMARIES_LIST":
        return this.#ctx.directory.listProjects()
          .map((project) => this.#projectSummary(project.projectId))
          .filter((summary): summary is ProjectSummary => summary !== null);
      case "PROJECT_SUMMARY_GET":
        return this.#projectSummary(q.projectId);

      case "BRANCHES_LIST":
        return this.#ctx.directory.listBranches(q.projectId);

      case "CHAPTERS_LIST":
        return this.#ctx.directory.listChapters(q.scope);

      case "LEGACY_MAPPING_GET":
        return this.#ctx.directory.getLegacyMapping(q.sourceSystem, q.externalType, q.externalId, q.sourceVersion ?? "");

      case "REVISION_VECTOR_GET": {
        const source = q.chapterId
          ? this.#ctx.kernel.getCurrentAcceptedSourceRevision({ ...q.scope, chapterId: q.chapterId })
          : null;
        return {
          sourceRevisionId: source?.id ?? null,
          designRevisionId: this.#ctx.kernel.getCurrentAcceptedDesignRevision(q.scope)?.id ?? null,
          planRevisionId: this.#ctx.kernel.getCurrentAcceptedPlanRevision(q.scope)?.id ?? null,
          canonRevisionId: this.#ctx.kernel.getActiveNarrativeRevision(q.scope)?.activeRevisionId ?? null
        };
      }

      case "DRAFT_GET": {
        return this.#ctx.kernel.getWorkingDraft(q.scope);
      }

      case "SOURCE_REVISIONS_LIST": {
        return this.#ctx.kernel.listSourceRevisions(q.scope);
      }

      case "HARD_STATE_GET": {
        if (q.boundary) {
          return this.#ctx.kernel.getStateAtBoundary(q.scope, q.boundary);
        }
        return this.#ctx.kernel.getHardState(q.scope);
      }

      case "NARRATIVE_STATE_GET": {
        return this.#ctx.kernel.getNarrativeState(q.scope, {
          ...(q.boundaryChapterId ? { boundaryChapterId: q.boundaryChapterId } : {}),
          ...(q.includeKnowledge === undefined ? {} : { includeKnowledge: q.includeKnowledge }),
          ...(q.recentCanonLimit === undefined ? {} : { recentCanonLimit: q.recentCanonLimit })
        });
      }

      case "CONTEXT_COMPILE": {
        const canonRevId = this.#ctx.kernel.getActiveNarrativeRevision(q.scope)?.activeRevisionId ?? "none";
        const designRevId = this.#ctx.kernel.getCurrentAcceptedDesignRevision(q.scope)?.id ?? "none";
        const planRevId = this.#ctx.kernel.getCurrentAcceptedPlanRevision(q.scope)?.id ?? "none";
        return this.#ctx.kernel.contextCompiler.compile({
          projectId: q.scope.projectId,
          branchId: q.scope.branchId,
          canonRevisionId: canonRevId,
          designRevisionId: designRevId,
          planRevisionId: planRevId,
          profile: q.profile,
          boundaryChapterId: q.boundaryChapterId,
          ...(q.boundary ? { boundary: q.boundary } : {}),
          ...(q.povCharacterEntityId ? { povCharacterEntityId: q.povCharacterEntityId } : {})
        });
      }

      case "OPERATIONS_LIST": {
        const filter: { status?: any; role?: string } = {};
        if (q.filter?.status) filter.status = q.filter.status;
        if (q.filter?.role) filter.role = q.filter.role;
        return this.#ctx.manager.listOperations(
          q.filter?.scope,
          Object.keys(filter).length > 0 ? filter : undefined
        );
      }

      case "OPERATION_GET": {
        return this.#ctx.manager.getOperation(q.operationId);
      }

      case "EVENTS_LIST": {
        return this.#ctx.manager.store.listOperationEvents(q.operationId, q.afterSequence ?? 0);
      }

      case "REVIEWS_LIST": {
        const reviewItems = [...this.#ctx.reviewService.listReviewItems(q.scope)];
        const existingIds = new Set(reviewItems.map((r) => r.id));

        const ops = this.#ctx.manager.listOperations(q.scope, {
          status: "WAITING_FOR_REVIEW"
        });
        for (const op of ops) {
          if (!existingIds.has(op.operationId)) {
            const item = this.#ctx.reviewService.registerReviewItem({
              id: op.operationId,
              type: "REVISION_PROPOSAL",
              operationId: op.operationId,
              sourceActor: op.actor,
              sourceRole: op.role,
              scope: { projectId: op.projectId, branchId: op.branchId, chapterId: op.chapterId },
              baseRevisionId: op.revisionBinding.canonRevisionId,
              title: `Review: ${op.taskType}`,
              semanticSummary: op.taskDescription,
              isBlocking: true,
              availableActions: ["ACCEPT", "REJECT"],
              payload: op.finalOutput ?? {},
              createdAt: op.updatedAt
            });
            reviewItems.push(item as any);
            existingIds.add(op.operationId);
          }
        }
        return reviewItems;
      }

      case "REVISION_HISTORY_GET": {
        const history: any[] = [];
        const activeNarrative = this.#ctx.kernel.getActiveNarrativeRevision(q.scope);
        if (activeNarrative) {
          let currentId: string | null = activeNarrative.activeRevisionId;
          while (currentId) {
            const rev = this.#ctx.kernel.getNarrativeRevision(currentId);
            if (!rev) break;
            const provKind: "HUMAN" | "AGENT" = rev.actor.kind === "user" ? "HUMAN" : "AGENT";
            history.push({
              revisionId: rev.id,
              revisionType: "CANON" as const,
              revisionNumber: rev.revisionNumber,
              actor: rev.actor,
              provenanceKind: provKind,
              provenanceDetail: `Activated via proposal ${rev.changeSetProposalId}`,
              timestamp: rev.activatedAt,
              summary: `Canon Revision #${rev.revisionNumber}`,
              isActive: rev.id === activeNarrative.activeRevisionId
            });
            currentId = rev.parentRevisionId;
          }
        }

        const currentDesign = this.#ctx.kernel.design.getCurrentAcceptedDesignRevision(q.scope);
        if (currentDesign) {
          history.push({
            revisionId: currentDesign.id,
            revisionType: "DESIGN" as const,
            revisionNumber: currentDesign.revisionNumber,
            actor: currentDesign.actor,
            provenanceKind: currentDesign.actor.kind === "user" ? "HUMAN" : "AGENT",
            provenanceDetail: `Accepted from operation ${currentDesign.operationId}`,
            timestamp: currentDesign.createdAt,
            summary: `Design Revision #${currentDesign.revisionNumber}`,
            isActive: true
          });
        }

        const currentPlan = this.#ctx.kernel.plan.getCurrentAcceptedPlanRevision(q.scope);
        if (currentPlan) {
          history.push({
            revisionId: currentPlan.id,
            revisionType: "PLAN" as const,
            revisionNumber: currentPlan.revisionNumber,
            actor: currentPlan.actor,
            provenanceKind: currentPlan.actor.kind === "user" ? "HUMAN" : "AGENT",
            provenanceDetail: `Accepted from operation ${currentPlan.operationId}`,
            timestamp: currentPlan.createdAt,
            summary: `Plan Revision #${currentPlan.revisionNumber} (${currentPlan.plotNodes.length} plot nodes)`,
            isActive: true
          });
        }

        try {
          const catalog = this.#ctx.kernel.listChapterCatalog(q.scope);
          const chapterIds = new Set(catalog.map((c) => c.chapterId));
          if (currentPlan?.chapterContracts) {
            for (const ch of currentPlan.chapterContracts) {
              chapterIds.add(ch.id);
            }
          }
          for (const chId of chapterIds) {
            const sourceRevs = this.#ctx.kernel.listSourceRevisions({ ...q.scope, chapterId: chId });
            for (const s of sourceRevs) {
              history.push({
                revisionId: s.id,
                revisionType: "SOURCE" as const,
                revisionNumber: s.versionNumber,
                actor: s.acceptedBy ?? { kind: "user", id: s.origin.source },
                provenanceKind: s.acceptedBy?.kind === "agent" ? "AGENT" : "HUMAN",
                provenanceDetail: `Source Revision for Chapter ${s.chapterId}`,
                timestamp: s.createdAt,
                summary: `Source Revision #${s.versionNumber} for Chapter ${s.chapterId}`,
                isActive: s.isCurrentAccepted
              });
            }
          }
        } catch {
          // ignore
        }

        return Object.freeze(history.sort((a, b) => b.timestamp - a.timestamp));
      }

      case "DESIGN_CURRENT_GET": {
        return this.#ctx.kernel.design.getCurrentAcceptedDesignRevision(q.scope);
      }

      case "PLAN_CURRENT_GET": {
        return this.#ctx.kernel.plan.getCurrentAcceptedPlanRevision(q.scope);
      }

      case "PLAN_DRIFT_LIST": {
        return this.#ctx.kernel.listPlanDriftReports(q.scope);
      }

      case "REALIZATION_REPORT_GET": {
        return this.#ctx.kernel.realization.getRealizationReport(q.scope, q.chapterId);
      }
      case "PROMPT_DEFINITIONS_LIST": return this.#ctx.promptStore.listDefinitions();
      case "PROMPT_REVISIONS_LIST": return this.#ctx.promptStore.listRevisions(q.promptKey);
      case "PROMPT_ACTIVE_GET": return this.#ctx.promptStore.getActive(q.promptKey);
      case "PROMPT_BUNDLE_PREVIEW": return this.#ctx.promptStore.resolveBundle(q.role);
      case "PROMPT_OPERATION_PROVENANCE_GET": return this.#ctx.promptStore.getOperationProvenance(q.operationId);
      case "NARRATIVE_EXPLORE": return this.#ctx.kernel.narrativeExplore.explore(q.input);
      case "SYSTEM_LOGS_QUERY": return this.#ctx.logger.query(q.filter);
      case "DIAGNOSTICS_SUMMARY_GET": return this.#ctx.logger.summary();

      // --- Pi Queries (Wave 05) ---
      case "PI_SESSION_LIST": return this.#ctx.piSessionService.listSessions(q);
      case "PI_SESSION_GET": {
        const s = this.#ctx.piSessionService.getSession(q.sessionId);
        if (!s) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", `Pi session '${q.sessionId}' not found.`);
        return s;
      }
      case "PI_SESSION_HISTORY": return await this.#ctx.piSessionService.getHistory(q.sessionId);
      case "PI_RESOURCE_LIST": return this.#ctx.piResourceService.listResources();
      case "PI_INTENT_PREVIEW": return previewPiIntent(q.text, this.#ctx.piResourceService.listSkills(
        q.projectId ? { projectId: q.projectId } : undefined
      ));
      case "PI_COMMAND_LIST": return this.#ctx.piResourceService.listCommands();
      case "PI_SKILL_LIST": return this.#ctx.piResourceService.listSkills({ ...(q.scope ? { scope: q.scope } : {}), ...(q.projectId ? { projectId: q.projectId } : {}) });
      case "PI_SKILL_GET": return this.#ctx.piResourceService.getSkill(q.id, q.scope, q.projectId);
      case "PI_EXTENSION_LIST": return this.#ctx.piResourceService.listExtensions();
      case "PI_MCP_SERVER_LIST": return this.#ctx.piResourceService.listMcpServers();
      case "PI_SESSION_STATUS": {
        const s = this.#ctx.piSessionService.getSession(q.sessionId);
        if (!s) throw new NarrativeAuthorityError("RESOURCE_NOT_FOUND", `Pi session '${q.sessionId}' not found.`);
        return { session: s, hasWriterLease: true };
      }

      // --- Working Context & Artifact Queries (Wave 05 - W5-L02) ---
      case "WORKING_CONTEXT_SNAPSHOT_GET": return this.#ctx.workingContextService.getSnapshot(q.snapshotId, q.expectedProjectId);
      case "WORKING_CONTEXT_CURRENT_GET": return this.#ctx.workingContextService.getCurrentSnapshot(q.projectId, q.branchId, q.surface);
      case "ARTIFACT_GET": return this.#ctx.artifactService.getArtifact(q.artifactId);
      case "ARTIFACT_LIST": return this.#ctx.artifactService.listArtifacts(q);
      case "ARTIFACT_APPLY_ATTEMPT_GET": return this.#ctx.artifactService.getApplyAttempt(q.applyId);
      case "ARTIFACT_APPLY_ATTEMPTS_LIST": return this.#ctx.artifactService.listApplyAttempts(q.artifactId);
      case "CHAPTER_AUDIT_LATEST_GET": return this.#ctx.kernel.listChapterAuditRuns(q.scope, q.chapterId).find(run => !q.mode || run.report.request.mode === q.mode) ?? null;
      case "KNOWLEDGE_AUTHOR_DECISIONS_LIST": {
        const run = this.#ctx.kernel.getReadBoundary().getChapterAuditRun?.(q.analysisRunId);
        if (!run || run.projectId !== q.scope.projectId || run.branchId !== q.scope.branchId) throw new NarrativeAuthorityError("CROSS_SCOPE_REFERENCE_PROHIBITED", "Analysis does not belong to the requested scope");
        return this.#ctx.kernel.semantic.listKnowledgeDecisions(q.scope, q.analysisRunId);
      }

      // --- Retrieval Index Queries (Wave 05 - W5-L05) ---
      case "NARRATIVE_SEARCH": return this.#ctx.kernel.search(q.queryInput);
      case "NARRATIVE_SEARCH_STATS": return this.#ctx.kernel.getSearchIndexStats(q.scope);

      // --- Derived Narrative Graph Queries (Wave 05 - W5-L06) ---
      case "NARRATIVE_GRAPH_NEIGHBORHOOD": return this.#ctx.kernel.getGraphNeighborhood(q.queryInput);
      case "NARRATIVE_GRAPH_STATS": return this.#ctx.kernel.getGraphStats(q.scope);
      case "NARRATIVE_DERIVED_STATE_LIST": return this.#ctx.kernel.getDerivedProjectionBuildStates(q.scope);

      // --- Explorer Views Queries (Wave 05 - W5-L08) ---
      case "CANON_TIMELINE_GET": return this.#ctx.kernel.listCanonEventsForBranch(q.scope);
      case "ENTITIES_LIST": return this.#ctx.kernel.listEntities(q.scope);
      case "ENTITY_GET": return this.#ctx.kernel.getEntity(q.entityId);
      case "ENTITY_LINEAGE_GET": return this.#ctx.kernel.listEntityLineage(q.entityId);
      case "MENTIONS_LIST": return this.#ctx.kernel.listMentions(q.scope);
      case "UNRESOLVED_MENTIONS_LIST": return this.#ctx.kernel.listUnresolvedMentions(q.scope);
      case "CHARACTER_KNOWLEDGE_LIST": return this.#ctx.kernel.listCharacterKnowledge(q.scope, q.entityId);
      case "READER_KNOWLEDGE_LIST": return this.#ctx.kernel.listReaderKnowledge(q.scope);
      case "EVIDENCE_ANCHOR_GET": return this.#ctx.kernel.getEvidenceAnchor(q.anchorId);

      // --- Pi Attachment Queries ---
      case "ATTACHMENT_GET": {
        if (!this.#ctx.piAttachmentService) {
          throw new NarrativeAuthorityError("SERVICE_UNAVAILABLE", "PiAttachmentService is not configured");
        }
        return this.#ctx.piAttachmentService.getAttachment(q.attachmentId);
      }
      case "ATTACHMENT_LIST": {
        if (!this.#ctx.piAttachmentService) {
          throw new NarrativeAuthorityError("SERVICE_UNAVAILABLE", "PiAttachmentService is not configured");
        }
        return this.#ctx.piAttachmentService.listAttachments(q.filter ?? {});
      }

      // --- Temporal Wiki & Story Ledger Queries (Wave 06 - W6-L01) ---
      case "TEMPORAL_WIKI_LIST": {
        const catalog = this.#ctx.kernel.listChapterCatalog(q.queryInput);
        const policy = normalizeNarrativeReadPolicy({
          catalog,
          role: q.queryInput.revealSpoilers === true ? "ARCHITECT" : "WRITER",
          requestedBoundaryChapterOrder: q.queryInput.boundaryChapterOrder,
          requestedIncludeDraftOverlay: q.queryInput.includeDraftOverlay,
          requestedRevealSpoilers: q.queryInput.revealSpoilers
        });
        return this.#ctx.kernel.listTemporalWikiEntries({
          ...q.queryInput,
          boundaryChapterOrder: policy.effectiveBoundary,
          includeDraftOverlay: policy.includeDraftOverlay,
          revealSpoilers: policy.revealSpoilers
        });
      }
      case "TEMPORAL_WIKI_GET": {
        return this.#ctx.kernel.getTemporalWikiEntry(q.entryId);
      }
      case "STORY_LEDGER_GET": {
        const catalog = this.#ctx.kernel.listChapterCatalog(q.scope);
        const policy = normalizeNarrativeReadPolicy({
          catalog,
          role: "ARCHITECT",
          requestedBoundaryChapterId: q.boundaryChapterId,
          requestedBoundaryChapterOrder: q.boundaryChapterOrder,
          requestedIncludeDraftOverlay: q.includeDraftOverlay,
          requestedRevealSpoilers: true
        });
        return this.#ctx.kernel.storyLedger.buildLedger(q.scope, {
          ...(policy.effectiveChapterId ? { boundaryChapterId: policy.effectiveChapterId } : {}),
          boundaryChapterOrder: policy.effectiveBoundary,
          includeDraftOverlay: policy.includeDraftOverlay,
          ...(q.includeBoundaryState !== undefined ? { includeBoundaryState: q.includeBoundaryState } : {}),
          revealSpoilers: policy.revealSpoilers
        });
      }
      case "WIKI_CONTEXT_PREVIEW": {
        return this.#ctx.kernel.temporalWiki.previewTriggers(q.request);
      }

      // --- Novel DeepWiki Thread & Relation Graph Queries (Wave 07 - W7-L01) ---
      case "WIKI_THREAD_LIST": {
        return this.#ctx.kernel.listWikiThreadPages(q.queryInput);
      }
      case "WIKI_THREAD_GET": {
        return this.#ctx.kernel.getWikiThreadPage(q.threadId);
      }
      case "WIKI_GRAPH_GET": {
        return this.#ctx.kernel.buildWikiRelationGraph(q.queryInput);
      }
      // --- Wave 8: NovelGraph Queries ---
      case "NOVEL_GRAPH_EXPLORE": {
        const scope = { projectId: q.input.projectId, branchId: q.input.branchId };
        const catalog = this.#ctx.kernel.listChapterCatalog(scope);
        const policy = normalizeNarrativeReadPolicy({
          catalog,
          role: (q.input.role ?? (q.input.revealSpoilers === true ? "ARCHITECT" : "WRITER")) as import("@narrative-os/contracts").LogicalRole,
          discussionBoundary: {
            ...(q.input.boundaryChapterId ? { chapterId: q.input.boundaryChapterId } : {}),
            ...(q.input.boundaryChapterOrder !== undefined ? { chapterOrder: q.input.boundaryChapterOrder } : {}),
            ...(q.input.includeDraftOverlay !== undefined ? { includeDraftOverlay: q.input.includeDraftOverlay } : {})
          },
          requestedIncludeDraftOverlay: q.input.includeDraftOverlay,
          requestedRevealSpoilers: q.input.revealSpoilers
        });
        return this.#ctx.kernel.novelGraph.explore({
          ...q.input,
          role: policy.role,
          ...(policy.effectiveChapterId ? { boundaryChapterId: policy.effectiveChapterId } : {}),
          boundaryChapterOrder: policy.effectiveBoundary,
          includeDraftOverlay: policy.includeDraftOverlay,
          revealSpoilers: policy.revealSpoilers
        });
      }
      case "CHAPTER_IMPACT_BLAST_RADIUS": {
        return this.#ctx.kernel.novelGraph.computeBlastRadius(
          q.scope,
          q.chapterId,
          q.terms,
          q.includeDraftOverlay !== false,
          {
            ...(q.filterChapterOrder !== undefined ? { filterChapterOrder: q.filterChapterOrder } : {}),
            ...(q.maxHits !== undefined ? { maxHits: q.maxHits } : {})
          }
        );
      }
      case "NOVEL_GRAPH_PARAGRAPH_CONTEXT": {
        return this.#ctx.kernel.novelGraph.getParagraphContext(
          { projectId: q.input.projectId, branchId: q.input.branchId },
          q.input
        );
      }
      // --- Wave 9 Queries ---
      case "WIKI_PROPOSALS_LIST": {
        return this.#ctx.kernel.listWikiProposals(q.scope, q.status, {
          ...(q.chapterId ? { chapterId: q.chapterId } : {}),
          ...(q.onlyValidEvidence !== undefined ? { onlyValidEvidence: q.onlyValidEvidence } : {})
        });
      }
      case "OPEN_LOOP_OVERRIDES_LIST": {
        return this.#ctx.kernel.listOpenLoopOverrides(q.scope);
      }
      case "CHAPTER_BEAT_CARD_GET": {
        return this.#ctx.kernel.getChapterBeatCard(q.scope, q.chapterId);
      }
      case "CHAPTER_HANDOFF_PREVIEW_GET": {
        return buildChapterHandoffPreview(
          this.#ctx.kernel,
          q.scope,
          q.fromChapterId,
          q.includeDraftOverlay ?? false
        );
      }

      // --- Phase 1-4 Hierarchical Wiki Overview, Role Routing & Batch Chapter Overview Queries ---
      case "BOOK_WIKI_OVERVIEW_GET": {
        return this.#ctx.kernel.storyLedger.buildBookWikiOverview(q.scope, {
          ...(q.boundaryChapterId ? { boundaryChapterId: q.boundaryChapterId } : {}),
          ...(q.boundaryChapterOrder !== undefined ? { boundaryChapterOrder: q.boundaryChapterOrder } : {}),
          ...(q.includeDraftOverlay !== undefined ? { includeDraftOverlay: q.includeDraftOverlay } : {}),
          ...(q.revealSpoilers !== undefined ? { revealSpoilers: q.revealSpoilers } : {})
        });
      }

      case "SETTINGS_ROLE_MODEL_OVERRIDES_GET": {
        return this.#ctx.settings.getRoleModelOverrides();
      }

      case "CHAPTERS_OVERVIEW_LIST": {
        return this.#listChaptersOverview(q.scope);
      }

      default: {
        const unknown = (q as any).query;
        throw new NarrativeAuthorityError("COMMAND_NOT_FOUND", `Unknown query: ${unknown}`);
      }
    }

  }

  #projectSummary(projectId: string): ProjectSummary | null {
    const base = this.#ctx.directory.getProjectSummaryBase(projectId);
    if (!base) return null;
    const scope = { projectId, branchId: base.defaultBranchId };
    const reviews = this.#ctx.reviewService.listReviewItems(scope);
    const latestAcceptedSource = this.#ctx.directory.listChapters(scope)
      .map((chapter) => this.#ctx.kernel.getCurrentAcceptedSourceRevision(chapter))
      .filter((revision): revision is SourceRevision => revision !== null)
      .sort((left, right) => right.createdAt - left.createdAt)[0] ?? null;
    const currentRevisions = {
      sourceRevisionId: latestAcceptedSource?.id ?? null,
      designRevisionId: this.#ctx.kernel.getCurrentAcceptedDesignRevision(scope)?.id ?? null,
      planRevisionId: this.#ctx.kernel.getCurrentAcceptedPlanRevision(scope)?.id ?? null,
      canonRevisionId: this.#ctx.kernel.getActiveNarrativeRevision(scope)?.activeRevisionId ?? null
    };
    return {
      ...base,
      pendingReviewCount: reviews.length,
      blockingFindingCount: reviews.filter((item) => item.isBlocking).length,
      driftCount: this.#ctx.kernel.listPlanDriftReports(scope).length,
      currentRevisions
    };
  }

  #resolveChapterForQualityCheck(
    scope: ProjectBranch,
    input: {
      chapterId?: string | undefined;
      chapterOrder?: number | undefined;
      chapterTitle?: string | undefined;
      draftText?: string | undefined;
      includeDraftOverlay: boolean;
    }
  ): {
    readonly chapterId: string | null;
    readonly chapterOrder: number;
    readonly chapterTitle: string;
    readonly draftText: string;
  } {
    const catalog = [...this.#ctx.kernel.listChapterCatalog(scope)].sort(
      (a, b) => a.narrativeOrder - b.narrativeOrder
    );
    const matched = input.chapterId
      ? catalog.find((c) => c.chapterId === input.chapterId)
      : input.chapterOrder !== undefined
        ? catalog.find((c) => c.narrativeOrder === input.chapterOrder)
        : catalog[catalog.length - 1];

    const chapterId = input.chapterId ?? matched?.chapterId ?? null;
    const chapterOrder = input.chapterOrder ?? matched?.narrativeOrder ?? 1;
    const chapterTitle = input.chapterTitle ?? matched?.title ?? `第${chapterOrder}章`;

    let draftText = input.draftText;
    if (draftText === undefined && chapterId) {
      const draft = input.includeDraftOverlay
        ? this.#ctx.kernel.getWorkingDraft({ ...scope, chapterId })
        : null;
      const accepted = this.#ctx.kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId });
      draftText = draft?.content ?? accepted?.content ?? "";
    }

    return {
      chapterId,
      chapterOrder,
      chapterTitle,
      draftText: draftText ?? ""
    };
  }

  #collectPriorChapterTexts(
    scope: ProjectBranch,
    targetChapterOrder: number,
    includeDraftOverlay: boolean,
    maxPriorChapters = 10
  ): PriorChapterTextRef[] {
    const catalog = [...this.#ctx.kernel.listChapterCatalog(scope)]
      .filter((c) => c.narrativeOrder < targetChapterOrder)
      .sort((a, b) => a.narrativeOrder - b.narrativeOrder);
    const recentPrior = catalog.slice(-maxPriorChapters);
    const refs: PriorChapterTextRef[] = [];
    for (const ch of recentPrior) {
      const draft = includeDraftOverlay
        ? this.#ctx.kernel.getWorkingDraft({ ...scope, chapterId: ch.chapterId })
        : null;
      const accepted = this.#ctx.kernel.getCurrentAcceptedSourceRevision({ ...scope, chapterId: ch.chapterId });
      const text = (includeDraftOverlay && draft?.content?.trim() ? draft.content : accepted?.content) ?? "";
      if (text.trim().length > 0) {
        refs.push({ chapterOrder: ch.narrativeOrder, text });
      }
    }
    return refs;
  }

  #listChaptersOverview(scope: ProjectBranch): readonly ChapterOverviewItem[] {
    const chapters = this.#ctx.directory.listChapters(scope);
    const plan = this.#ctx.kernel.plan.getCurrentAcceptedPlanRevision(scope);
    const volumes = plan?.volumeContracts ?? [];

    const resolveVolume = (order: number): { volumeNumber: number; volumeTitle: string } => {
      for (const vol of volumes) {
        if (order >= vol.targetChapterRange.start && order <= vol.targetChapterRange.end) {
          return { volumeNumber: vol.volumeNumber, volumeTitle: vol.title };
        }
      }
      return { volumeNumber: 1, volumeTitle: "默认第一卷" };
    };

    const pendingSubmittedChapterIds = new Set<string>();
    try {
      for (const review of this.#ctx.reviewService.listReviewItems(scope)) {
        if (review.type === "MANUSCRIPT_SOURCE") {
          const chId = (review.payload as { chapterId?: unknown } | undefined)?.chapterId;
          if (typeof chId === "string" && chId) {
            pendingSubmittedChapterIds.add(chId);
          } else if (review.scope?.chapterId) {
            pendingSubmittedChapterIds.add(review.scope.chapterId);
          }
        }
      }
    } catch {
      // Non-fatal
    }

    const batchMetaFn = (this.#ctx.narrativeStore as any)?.listChapterDraftAndSourceMeta;
    if (typeof batchMetaFn === "function") {
      const rawMeta = batchMetaFn.call(this.#ctx.narrativeStore, scope) as Array<{
        chapterId: string;
        draftVersion: number | null;
        draftCharCount: number;
        draftHash: string | null;
        acceptedRevisionId: string | null;
        acceptedCharCount: number;
        hasSubmittedRevision?: boolean | undefined;
      }>;
      const metaByChapterId = new Map(rawMeta.map((row) => [row.chapterId, row]));
      return chapters.map((chapter) => {
        const meta = metaByChapterId.get(chapter.chapterId);
        const vol = resolveVolume(chapter.narrativeOrder);
        const sourceStatus: ChapterSourceStatus = meta?.acceptedRevisionId
          ? "SOURCE_ACCEPTED"
          : (meta?.hasSubmittedRevision || pendingSubmittedChapterIds.has(chapter.chapterId))
            ? "SOURCE_SUBMITTED"
            : "DRAFTING";
        return {
          ...chapter,
          sourceStatus,
          draftVersion: meta?.draftVersion ?? null,
          draftCharCount: meta?.draftCharCount ?? 0,
          draftHash: meta?.draftHash ?? null,
          acceptedRevisionId: meta?.acceptedRevisionId ?? null,
          acceptedCharCount: meta?.acceptedCharCount ?? 0,
          volumeNumber: vol.volumeNumber,
          volumeTitle: vol.volumeTitle
        };
      });
    }

    // Fallback single-pass computation when batch store helper is not attached
    const revisions = this.#ctx.kernel.getReadBoundary().listSourceRevisionsForBranch(scope);
    const revByChapter = new Map<string, SourceRevision[]>();
    for (const rev of revisions) {
      let arr = revByChapter.get(rev.chapterId);
      if (!arr) {
        arr = [];
        revByChapter.set(rev.chapterId, arr);
      }
      arr.push(rev);
    }

    return chapters.map((chapter) => {
      const chRevs = revByChapter.get(chapter.chapterId) ?? [];
      const acceptedRev = chRevs.find((r) => r.isCurrentAccepted) ?? chRevs.filter((r) => r.state === "ACCEPTED").at(-1) ?? null;
      const hasReady = chRevs.some((r) => r.state === "READY_FOR_REVIEW") || pendingSubmittedChapterIds.has(chapter.chapterId);
      const sourceStatus: ChapterSourceStatus = acceptedRev
        ? "SOURCE_ACCEPTED"
        : hasReady
          ? "SOURCE_SUBMITTED"
          : "DRAFTING";
      const draft = this.#ctx.kernel.getWorkingDraft({ ...scope, chapterId: chapter.chapterId });
      const vol = resolveVolume(chapter.narrativeOrder);
      return {
        ...chapter,
        sourceStatus,
        draftVersion: draft?.draftVersion ?? null,
        draftCharCount: draft?.content.length ?? 0,
        draftHash: draft ? createHash("sha256").update(draft.content, "utf8").digest("hex") : null,
        acceptedRevisionId: acceptedRev?.id ?? null,
        acceptedCharCount: acceptedRev?.content.length ?? 0,
        volumeNumber: vol.volumeNumber,
        volumeTitle: vol.volumeTitle
      };
    });
  }
}







