import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NarrativeKernel } from "@narrative-os/kernel";
import {
  SqliteNarrativeStore,
  SqliteOperationStore,
  SqliteReviewStore,
  SqliteProjectDirectoryStore,
  SqlitePromptStore,
  SqlitePiSessionRegistryStore
} from "@narrative-os/storage-sqlite";

import {
  OperationManager,
  OperationEventBus,
  CheckpointManager,
  RevisionGuard,
  IdempotentEffectExecutor,
  AgentOperationRunner,
  WorkflowEngine,
  PiAgentAdapter,
  ToolPermissionGate,
  DEFAULT_BASE_SYSTEM_PROMPT,
  DEFAULT_ROLE_OVERLAYS,
  DEFAULT_RUNTIME_INJECTION_TEMPLATE
} from "@narrative-os/agent-adapter";
import type { Actor } from "@narrative-os/contracts";
import { CredentialStore } from "./credentials.js";
import { SettingsManager } from "./settings.js";
import { ModelProviderFactory } from "./provider-factory.js";
import { AuthorityConfig } from "./authority-config.js";
import { DerivedWorker } from "./derived-worker.js";
import { SessionManager } from "./session.js";
import { SseStreamManager } from "./events.js";
import { CommandDispatcher } from "./commands.js";
import { AuthoringService } from "./authoring-service.js";
import { EasyWritingImporter } from "./import-easy-writing.js";
import { ReviewService } from "./review-service.js";
import { ProjectAssetService } from "./project-assets.js";
import { RuntimeLogger } from "./observability/logger.js";
import { resolveResourceRoots } from "./pi/narrative-resource-roots.js";
import { PiResourceService } from "./pi/pi-resource-service.js";
import { PiSessionService } from "./pi/pi-session-service.js";
import { WorkingContextService } from "./working-context-service.js";
import { ArtifactService } from "./artifact-service.js";
import { ArtifactApplyCoordinator } from "./artifact-apply-coordinator.js";
import { DraftReplanService } from "./draft-replan-service.js";
import { ChapterAuditService } from "./chapter-audit-service.js";
import { PiAttachmentService } from "./pi/pi-attachment-service.js";
import { SourceStructuringService } from "./pi/source-structuring-service.js";
import { ChapterConsolidationService } from "./chapter-consolidation-service.js";
import { WikiThreadCompilerService } from "./wiki-thread-compiler-service.js";
import { AdversarialCriticService } from "./adversarial-critic-service.js";


export interface RuntimeBootstrapOptions {
  readonly dataDir: string;
  readonly defaultActor?: Actor | undefined;
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly bootstrapCapability?: string | undefined;
  readonly sessionTtlMs?: number | undefined;
}

export interface RuntimeInstance {
  readonly dataDir: string;
  readonly kernel: NarrativeKernel;
  readonly narrativeStore: SqliteNarrativeStore;
  readonly operationStore: SqliteOperationStore;
  readonly manager: OperationManager;
  readonly runner: AgentOperationRunner;
  readonly workflowEngine: WorkflowEngine;
  readonly settings: SettingsManager;
  readonly credentials: CredentialStore;
  readonly providerFactory: ModelProviderFactory;
  readonly authorityConfig: AuthorityConfig;
  readonly derivedWorker: DerivedWorker;
  readonly authoringService: AuthoringService;
  readonly importer: EasyWritingImporter;
  readonly reviewStore: SqliteReviewStore;
  readonly reviewService: ReviewService;
  readonly directory: SqliteProjectDirectoryStore;
  readonly projectAssets: ProjectAssetService;
  readonly promptStore: SqlitePromptStore;
  readonly piSessionRegistryStore: SqlitePiSessionRegistryStore;
  readonly piResourceService: PiResourceService;
  readonly piSessionService: PiSessionService;
  readonly workingContextService: WorkingContextService;
  readonly artifactService: ArtifactService;
  readonly piAttachmentService: PiAttachmentService;
  readonly sourceStructuringService: SourceStructuringService;
  readonly draftReplanService: DraftReplanService;
  readonly chapterAuditService: ChapterAuditService;
  readonly adversarialCriticService: AdversarialCriticService;
  readonly chapterConsolidationService: ChapterConsolidationService;
  readonly wikiThreadCompilerService: WikiThreadCompilerService;
  readonly logger: RuntimeLogger;
  readonly sessionManager: SessionManager;
  readonly sseStreamManager: SseStreamManager;
  readonly dispatcher: CommandDispatcher;
  readonly close: () => Promise<void>;
}


export async function createRuntime(options: RuntimeBootstrapOptions): Promise<RuntimeInstance> {
  const startTime = Date.now();
  await mkdir(options.dataDir, { recursive: true });
  const logger = await RuntimeLogger.open(options.dataDir);
  logger.info("RUNTIME", "RUNTIME_BOOTSTRAP_STARTED", "Runtime bootstrap started");

  const dbPath = join(options.dataDir, "narrative.db");
  const narrativeStore = new SqliteNarrativeStore(dbPath);
  const kernel = new NarrativeKernel(narrativeStore);

  const rawDb = new DatabaseSync(dbPath);
  // Every connection must enforce the authority schema's foreign keys and WAL concurrency pragmas.
  // Without busy_timeout on rawDb, concurrent writes against narrativeStore immediately throw SQLITE_BUSY.
  rawDb.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -65536;
    PRAGMA temp_store = MEMORY;
  `);
  const operationStore = new SqliteOperationStore(rawDb);
  const reviewStore = new SqliteReviewStore(rawDb);
  const directory = new SqliteProjectDirectoryStore(rawDb);
  const promptStore = new SqlitePromptStore(rawDb);
  const piSessionRegistryStore = new SqlitePiSessionRegistryStore(rawDb);
  promptStore.seedDefaults([
    { promptKey: "base-system", layerKind: "BASE_SYSTEM", content: DEFAULT_BASE_SYSTEM_PROMPT },
    ...Object.entries(DEFAULT_ROLE_OVERLAYS).map(([role, content]) => ({ promptKey: `role-${role.toLowerCase()}`, layerKind: "ROLE_OVERLAY" as const, role: role as any, content })),
    { promptKey: "runtime-injection", layerKind: "RUNTIME_INJECTION_TEMPLATE", content: DEFAULT_RUNTIME_INJECTION_TEMPLATE }
  ]);
  const projectAssets = new ProjectAssetService(options.dataDir);

  const eventBus = new OperationEventBus(operationStore);
  const checkpointManager = new CheckpointManager(operationStore);
  const revisionGuard = new RevisionGuard(kernel);
  const idempotentExecutor = new IdempotentEffectExecutor(operationStore);

  const manager = new OperationManager({
    store: operationStore,
    kernel,
    eventBus,
    checkpointManager,
    revisionGuard,
    idempotentExecutor
  });

  const credentials = new CredentialStore(options.dataDir);
  const settings = new SettingsManager(options.dataDir, credentials);
  const providerFactory = new ModelProviderFactory(settings, credentials);
  const authorityConfig = new AuthorityConfig();
  const derivedWorker = new DerivedWorker(kernel);
  const authoringService = new AuthoringService(kernel, manager, derivedWorker);
  const importer = new EasyWritingImporter(kernel);

  const workingContextService = new WorkingContextService(rawDb);
  const artifactService = new ArtifactService(workingContextService, rawDb);
  const artifactApplyCoordinator = new ArtifactApplyCoordinator(artifactService);
  const resourceRoots = resolveResourceRoots(options.dataDir);
  const piResourceService = new PiResourceService(resourceRoots, options.dataDir);
  const piAttachmentService = new PiAttachmentService(narrativeStore);
  const piSessionService = new PiSessionService(piSessionRegistryStore, kernel, providerFactory, workingContextService, options.dataDir, artifactService, rawDb, piAttachmentService, piResourceService, promptStore);

  const gate = new ToolPermissionGate(kernel);
  const adapter = new PiAgentAdapter(kernel);
  const runner = new AgentOperationRunner(manager, adapter);
  const workflowEngine = new WorkflowEngine(manager, runner);

  const reviewService = new ReviewService({
    kernel,
    reviewStore,
    manager,
    authoringService,
    workflowEngine
  });
  const draftReplanService = new DraftReplanService({ store: narrativeStore, workingContext: workingContextService, artifactService, runner, providerFactory, promptStore, reviewService, piSessionService });
  const chapterAuditService = new ChapterAuditService(kernel, workingContextService, providerFactory);
  if (!piSessionService.taskExecutionService) throw new Error("TASK_EXECUTION_UNAVAILABLE");
  piSessionService.taskExecutionService.registerChapterAuditHandler(
    (request, profileId, execution) => chapterAuditService.run(request, profileId, execution)
  );
  const sourceStructuringService = new SourceStructuringService(kernel);
  const adversarialCriticService = new AdversarialCriticService(kernel, providerFactory, piResourceService);
  const chapterConsolidationService = new ChapterConsolidationService(kernel, providerFactory);
  const wikiThreadCompilerService = new WikiThreadCompilerService(kernel, providerFactory);

  const reusableBootstrap = process.env.NARRATIVE_REUSABLE_BOOTSTRAP === "1";
  const envBootstrapTtlMs = Number.parseInt(process.env.NARRATIVE_BOOTSTRAP_TTL_MS ?? "", 10);
  const sessionManager = new SessionManager({
    actor: options.defaultActor,
    allowedOrigins: options.allowedOrigins,
    bootstrapCapability: options.bootstrapCapability,
    ...(Number.isFinite(envBootstrapTtlMs) && envBootstrapTtlMs > 0 ? { bootstrapTtlMs: envBootstrapTtlMs } : {}),
    sessionTtlMs: options.sessionTtlMs,
    reusableBootstrap
  });

  const sseStreamManager = new SseStreamManager(eventBus);

  const dispatcher = new CommandDispatcher({
    kernel,
    narrativeStore,
    manager,
    runner,
    workflowEngine,
    settings,
    providerFactory,
    authorityConfig,
    derivedWorker,
    authoringService,
    importer,
    reviewService,
    directory,
    projectAssets,
    promptStore,
    piSessionRegistryStore,
    piResourceService,
    piSessionService,
    piAttachmentService,
    sourceStructuringService,
    workingContextService,
    artifactService,
    artifactApplyCoordinator,
    draftReplanService,
    chapterAuditService,
    adversarialCriticService,
    chapterConsolidationService,
    wikiThreadCompilerService,
    logger,
    startTime
  });

  return {
    dataDir: options.dataDir,
    kernel,
    narrativeStore,
    operationStore,
    reviewStore,
    reviewService,
    directory,
    projectAssets,
    promptStore,
    piSessionRegistryStore,
    piResourceService,
    piSessionService,
    workingContextService,
    artifactService,
    piAttachmentService,
    sourceStructuringService,
    draftReplanService,
    chapterAuditService,
    adversarialCriticService,
    chapterConsolidationService,
    wikiThreadCompilerService,
    logger,
    manager,
    runner,
    workflowEngine,
    settings,
    credentials,
    providerFactory,
    authorityConfig,
    derivedWorker,
    authoringService,
    importer,
    sessionManager,
    sseStreamManager,
    dispatcher,
    close: async () => {
      derivedWorker.stop();
      await piSessionService.closeAll();
      sseStreamManager.close();
      await piResourceService.close();
      kernel.close();
      rawDb.close();
      logger.info("RUNTIME", "RUNTIME_CLOSED", "Runtime closed cleanly");
      logger.close();
    }
  };
}
