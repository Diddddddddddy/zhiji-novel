import { mkdtemp, rm } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeWorkingTextHash, type ProjectBranch } from "@narrative-os/contracts";
import { NarrativeKernel } from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";

type Fixture = {
  readonly name: string;
  readonly text: string;
  readonly assertedState: boolean;
};

const FIXTURES: readonly Fixture[] = [
  { name: "asserted-arrival", text: "林砚来到了北城。", assertedState: true },
  { name: "negated-arrival", text: "林砚没有来到了北城。", assertedState: false },
  { name: "conditional-arrival", text: "如果林砚来到了北城，便会获得居所。", assertedState: false },
  { name: "remembered-arrival", text: "林砚回忆自己来到了旧城。", assertedState: false },
  { name: "quoted-arrival", text: "林砚说道：林砚来到了天门。", assertedState: false },
  { name: "asserted-death", text: "赵衡身亡。", assertedState: true },
];

describe("semantic benchmark: deterministic Chinese narrative fixture", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it("reports precision, recall, evidence safety, and p50/p95 latency", async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-semantic-benchmark-"));
    const store = new SqliteNarrativeStore(join(dir, "narrative.db"));
    const kernel = new NarrativeKernel(store);
    cleanups.push(async () => {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    });

    const scope: ProjectBranch = { projectId: "semantic-benchmark", branchId: "main" };
    const latencies: number[] = [];
    let truePositive = 0;
    let falsePositive = 0;
    let falseNegative = 0;
    let safeAssertionErrors = 0;

    for (const fixture of FIXTURES) {
      const contentHash = computeWorkingTextHash(fixture.text);
      const started = performance.now();
      const interpretation = kernel.semantic.interpret({
        scope,
        sourceId: `benchmark-${fixture.name}`,
        content: fixture.text,
        contentHash,
        chapterId: "chapter-1"
      });
      latencies.push(performance.now() - started);

      const predictedState = interpretation.events.some((event) => event.stateChanges.length > 0);
      if (predictedState && fixture.assertedState) truePositive += 1;
      if (predictedState && !fixture.assertedState) falsePositive += 1;
      if (!predictedState && fixture.assertedState) falseNegative += 1;
      if (!fixture.assertedState && predictedState) safeAssertionErrors += 1;
    }

    const sorted = [...latencies].sort((a, b) => a - b);
    const percentile = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
    const precision = truePositive / Math.max(1, truePositive + falsePositive);
    const recall = truePositive / Math.max(1, truePositive + falseNegative);
    const metrics = {
      fixtureCount: FIXTURES.length,
      precision: Number(precision.toFixed(4)),
      recall: Number(recall.toFixed(4)),
      safeAssertionErrors,
      p50Ms: Number(percentile(0.5).toFixed(2)),
      p95Ms: Number(percentile(0.95).toFixed(2)),
    };
    console.log(`[semantic-benchmark] ${JSON.stringify(metrics)}`);

    expect(metrics.fixtureCount).toBe(FIXTURES.length);
    expect(metrics.safeAssertionErrors).toBe(0);
    expect(metrics.precision).toBeGreaterThanOrEqual(0.8);
    expect(metrics.recall).toBeGreaterThanOrEqual(0.8);
    expect(metrics.p95Ms).toBeGreaterThan(0);
  });

  it("evaluates E2E-03 worldbuilding assertions (positive, negative, conditional, rumored) and entity disambiguation closure", async () => {
    const dir = await mkdtemp(join(tmpdir(), "narrative-worldbuilding-benchmark-"));
    const store = new SqliteNarrativeStore(join(dir, "narrative.db"));
    const kernel = new NarrativeKernel(store);
    cleanups.push(async () => {
      kernel.close();
      await rm(dir, { recursive: true, force: true });
    });

    const scope: ProjectBranch = { projectId: "worldbuilding-benchmark", branchId: "main" };
    const authorActor = { kind: "user" as const, id: "test-author" };

    // Register two characters with shared alias "白玉堂" to test disambiguation detection and resolution
    const entity1 = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "锦毛鼠",
      operationId: "op-create-e1",
      actor: authorActor,
      origin: { source: "benchmark" }
    });
    kernel.addAlias({
      entityId: entity1.id,
      alias: "白玉堂",
      actor: authorActor,
      operationId: "op-alias-e1"
    });

    const entity2 = kernel.createEntity({
      projectId: scope.projectId,
      branchId: scope.branchId,
      type: "Character",
      displayName: "假义士",
      operationId: "op-create-e2e",
      actor: authorActor,
      origin: { source: "benchmark" }
    });
    kernel.addAlias({
      entityId: entity2.id,
      alias: "白玉堂",
      actor: authorActor,
      operationId: "op-alias-e2"
    });

    // 4 worldbuilding setting sentences: positive, negative, conditional, rumored
    const worldbuildingFixtures = [
      {
        id: "wb-positive",
        text: "青云门位于天柱峰。",
        expectedPolarity: "POSITIVE" as const,
        expectedModality: "ASSERTED" as const,
      },
      {
        id: "wb-negative",
        text: "林砚不是魔道中人。",
        expectedPolarity: "NEGATED" as const,
        expectedModality: "ASSERTED" as const,
      },
      {
        id: "wb-conditional",
        text: "如果林砚是内门弟子，便能获得玄阳佩。",
        expectedPolarity: "POSITIVE" as const,
        expectedModality: "CONDITIONAL" as const,
      },
      {
        id: "wb-rumored",
        text: "据说黑塔建立在旧皇城地下。",
        expectedPolarity: "POSITIVE" as const,
        expectedModality: "RUMORED" as const,
      }
    ];

    let polarityMatches = 0;
    let modalityMatches = 0;
    let safeAssertionErrors = 0;

    for (const fixture of worldbuildingFixtures) {
      const hash = computeWorkingTextHash(fixture.text);
      const interpretation = kernel.semantic.interpret({
        scope,
        sourceId: `source-${fixture.id}`,
        content: fixture.text,
        contentHash: hash,
        chapterId: "ch-wb-1"
      });

      const matchedClaim = interpretation.claims.find(
        (c) => c.assertion.polarity === fixture.expectedPolarity && c.assertion.modality === fixture.expectedModality
      );

      if (matchedClaim) {
        polarityMatches++;
        modalityMatches++;
      } else {
        if (interpretation.claims.some((c) => c.assertion.polarity === fixture.expectedPolarity)) {
          polarityMatches++;
        }
      }

      // Safe assertion invariant: none of these worldbuilding/conditional setting sentences should produce hard canon state mutations
      const stateChanges = interpretation.events.flatMap((e) => e.stateChanges);
      if (stateChanges.length > 0) {
        safeAssertionErrors++;
      }
    }

    const claimPrecision = (polarityMatches + modalityMatches) / (worldbuildingFixtures.length * 2);
    expect(claimPrecision).toBeGreaterThanOrEqual(0.75);
    expect(safeAssertionErrors).toBe(0);

    // Entity Disambiguation Test
    const ambiguousText = "白玉堂是陷空岛义士。";
    const ambiguousHash = computeWorkingTextHash(ambiguousText);
    const initialInterpretation = kernel.semantic.interpret({
      scope,
      sourceId: "source-ambiguous",
      content: ambiguousText,
      contentHash: ambiguousHash,
      chapterId: "ch-wb-1"
    });

    const ambiguousCandidate = initialInterpretation.entities.find((e) => e.mentionText === "白玉堂");
    expect(ambiguousCandidate).toBeDefined();
    expect(ambiguousCandidate?.resolution.status).toBe("AMBIGUOUS");
    if (ambiguousCandidate?.resolution.status === "AMBIGUOUS") {
      expect(ambiguousCandidate.resolution.candidates.length).toBe(2);
    }

    // Apply author correction override to disambiguate to entity1
    const candidateFingerprint = kernel.semantic.candidateFingerprint("ENTITY", ambiguousCandidate!.sourceSpan);

    kernel.semantic.setOverride({
      overrideId: "override-disambig-01",
      projectId: scope.projectId,
      branchId: scope.branchId,
      sourceRevisionId: null,
      sourceContentHash: ambiguousHash,
      candidateKind: "ENTITY",
      candidateFingerprint,
      sourceSpan: ambiguousCandidate!.sourceSpan,
      correction: {
        resolution: {
          status: "EXISTING",
          entityId: entity1.id
        }
      },
      authorActor: "test-author",
      reason: "确认白玉堂为真义士锦毛鼠",
      createdAt: Date.now()
    });

    const reinterpreted = kernel.semantic.interpret({
      scope,
      sourceId: "source-ambiguous",
      content: ambiguousText,
      contentHash: ambiguousHash,
      chapterId: "ch-wb-1"
    });

    const resolvedCandidate = reinterpreted.entities.find((e) => e.mentionText === "白玉堂");
    expect(resolvedCandidate).toBeDefined();
    expect(resolvedCandidate?.resolution.status).toBe("EXISTING");
    if (resolvedCandidate?.resolution.status === "EXISTING") {
      expect(resolvedCandidate.resolution.entityId).toBe(entity1.id);
    }
  });
});

