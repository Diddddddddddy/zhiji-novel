import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NarrativeKernel } from "@narrative-os/kernel";
import { SqliteNarrativeStore } from "@narrative-os/storage-sqlite";
import type { Actor, AgentRevisionBinding } from "@narrative-os/contracts";
import { PiAgentAdapter, type ModelProvider } from "@narrative-os/agent-adapter";

const scope = { projectId: "w3-final-stale", branchId: "main" };
const author: Actor = { kind: "user", id: "author-final-audit" };

describe("W3-L01 final authority adversarial review", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("rejects a side effect when a previously absent Design revision appears during model execution", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-w3-final-stale-"));
    const store = new SqliteNarrativeStore(join(directory, "narrative.db"));
    const kernel = new NarrativeKernel(store);
    cleanups.push(async () => {
      kernel.close();
      await rm(directory, { recursive: true, force: true });
    });

    const provider: ModelProvider = {
      providerId: "adversarial-provider",
      modelId: "adversarial-model",
      async generate() {
        const { proposal } = kernel.design.proposeDesignChange({
          ...scope,
          baseRevisionId: null,
          changeSet: {
            baseRevisionId: null,
            added: [],
            updated: [],
            removed: []
          },
          actor: author,
          operationId: "audit-create-design"
        });
        kernel.design.acceptDesignProposal({
          proposalId: proposal.id,
          expectedCurrentRevisionId: null,
          actor: author,
          operationId: "audit-accept-design"
        });
        return {
          message: {
            role: "assistant" as const,
            content: "A proposal produced against the now-stale empty Design baseline."
          }
        };
      }
    };

    const binding: AgentRevisionBinding = {
      ...scope,
      canonRevisionId: null,
      designRevisionId: null,
      planRevisionId: null,
      sourceRevisionId: null
    };

    const result = await new PiAgentAdapter(kernel, provider).runRoleAgent({
      role: "ARCHITECT",
      task: "Propose a design change",
      ...scope,
      boundaryChapterId: "ch-1",
      revisions: binding,
      operationId: "audit-stale-agent"
    });

    expect(result.output.kind).toBe("STALE_OPERATION");
  });

  it("rejects entity reads whose object ID belongs to another project", async () => {
    const directory = await mkdtemp(join(tmpdir(), "narrative-w3-final-cross-scope-"));
    const store = new SqliteNarrativeStore(join(directory, "narrative.db"));
    const kernel = new NarrativeKernel(store);
    cleanups.push(async () => {
      kernel.close();
      await rm(directory, { recursive: true, force: true });
    });

    const foreignEntity = kernel.createEntity({
      projectId: "w3-final-foreign-project",
      branchId: "main",
      type: "Character",
      displayName: "Foreign project secret",
      origin: { source: "final-authority-audit" },
      actor: author,
      operationId: "audit-create-foreign-entity"
    });

    let turn = 0;
    const provider: ModelProvider = {
      providerId: "adversarial-provider",
      modelId: "adversarial-model",
      async generate() {
        turn += 1;
        if (turn === 1) {
          return {
            message: {
              role: "assistant" as const,
              content: "Read an entity by opaque ID.",
              toolCalls: [{
                id: "audit-cross-scope-read",
                name: "entity_read",
                arguments: { entityId: foreignEntity.id }
              }]
            }
          };
        }
        return {
          message: {
            role: "assistant" as const,
            content: "Done."
          }
        };
      }
    };

    const binding: AgentRevisionBinding = {
      projectId: "w3-final-bound-project",
      branchId: "main",
      canonRevisionId: null,
      designRevisionId: null,
      planRevisionId: null,
      sourceRevisionId: null
    };

    const result = await new PiAgentAdapter(kernel, provider).runRoleAgent({
      role: "CRITIC",
      task: "Read the supplied entity",
      projectId: binding.projectId,
      branchId: binding.branchId,
      boundaryChapterId: "ch-1",
      revisions: binding,
      operationId: "audit-cross-scope-agent"
    });

    expect(result.provenance.toolCalls).toHaveLength(1);
    expect(result.provenance.toolCalls[0]?.success).toBe(false);
    expect(result.provenance.toolCalls[0]?.error).toContain("CROSS_SCOPE_TOOL_CALL");
  });
});
