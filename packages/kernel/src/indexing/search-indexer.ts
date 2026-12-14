import type {
  NarrativeSearchDocument,
  NarrativeStore,
  ProjectBranch,
  SearchNamespace
} from "@narrative-os/contracts";
import { SearchDocumentBuilder } from "./search-document-builder.js";

type SearchBuildCommit = {
  buildState?: import("@narrative-os/contracts").DerivedProjectionBuildState;
  validateBeforeCommit?: () => void;
};

export class SearchIndexer {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  rebuildIndex(
    scope: ProjectBranch,
    targetNamespace?: SearchNamespace,
    commit?: SearchBuildCommit
  ): { inserted: number; updated: number; skipped: number; totalIndexed: number } {
    const namespacesToRebuild: SearchNamespace[] = targetNamespace
      ? [targetNamespace]
      : ["DESIGN", "PLAN", "CANON", "SOURCE", "WORKSPACE", "RESEARCH"];

    // Build first; namespace replacement is performed atomically after all
    // documents for that namespace are valid.
    const allDocs: NarrativeSearchDocument[] = [];

    if (namespacesToRebuild.includes("DESIGN")) {
      const activeDesign = this.#store.getCurrentAcceptedDesignRevision(scope);
      const docs = SearchDocumentBuilder.buildDesignDocuments(scope, activeDesign);
      allDocs.push(...docs);
    }

    if (namespacesToRebuild.includes("PLAN")) {
      const activePlan = this.#store.getCurrentAcceptedPlanRevision(scope);
      const docs = SearchDocumentBuilder.buildPlanDocuments(scope, activePlan);
      allDocs.push(...docs);
    }

    if (namespacesToRebuild.includes("CANON")) {
      const activeRev = this.#store.getActiveNarrativeRevision(scope);
      if (activeRev) {
        const events = this.#store.listEffectiveCanonEvents(scope, activeRev.activeRevisionId, { kind: "LATEST_CANON" });
        const docs = SearchDocumentBuilder.buildCanonDocuments(scope, events);
        allDocs.push(...docs);
      }
    }

    if (namespacesToRebuild.includes("SOURCE")) {
      const sourceRevisions = this.#store.listSourceRevisionsForBranch(scope);
      const docs = SearchDocumentBuilder.buildSourceDocuments(scope, sourceRevisions);
      allDocs.push(...docs);
    }

    if (namespacesToRebuild.includes("WORKSPACE") || namespacesToRebuild.includes("RESEARCH")) {
      const workspaceArtifacts = this.#store.listWorkspaceArtifacts(scope);
      const filtered = workspaceArtifacts.filter((art) => {
        if (art.type === "RESEARCH" && !namespacesToRebuild.includes("RESEARCH")) return false;
        if (art.type !== "RESEARCH" && !namespacesToRebuild.includes("WORKSPACE")) return false;
        return true;
      });
      const docs = SearchDocumentBuilder.buildWorkspaceDocuments(scope, filtered);
      allDocs.push(...docs);
    }

    let upsertResult = { inserted: 0, updated: 0, skipped: 0 };
    if (this.#store.replaceSearchNamespace) {
      if (commit && !targetNamespace) {
        throw new Error("SEARCH_BUILD_NAMESPACE_REQUIRED: atomic build state requires one target namespace");
      }
      for (const ns of namespacesToRebuild) {
        const namespaceDocs = allDocs.filter((doc) => doc.namespace === ns);
        const result = this.#store.replaceSearchNamespace(scope, ns, namespaceDocs, ns === targetNamespace ? commit : undefined);
        upsertResult = {
          inserted: upsertResult.inserted + result.inserted,
          updated: upsertResult.updated + result.updated,
          skipped: upsertResult.skipped + result.skipped
        };
      }
    } else {
      if (commit) {
        throw new Error("UNSUPPORTED_STORAGE: atomic search namespace replacement is required to commit build state");
      }
      for (const ns of namespacesToRebuild) this.#store.deleteSearchDocuments(scope, { namespace: ns });
      upsertResult = this.#store.upsertSearchDocuments(allDocs);
    }

    return {
      ...upsertResult,
      totalIndexed: allDocs.length
    };
  }

  incrementalUpdate(
    scope: ProjectBranch,
    namespace: SearchNamespace,
    commit?: SearchBuildCommit
  ): { inserted: number; updated: number; skipped: number; totalIndexed: number } {
    return this.rebuildIndex(scope, namespace, commit);
  }
}
