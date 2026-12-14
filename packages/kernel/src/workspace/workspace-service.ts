import type {
  ArchiveWorkspaceArtifactInput,
  CreateWorkspaceArtifactInput,
  NarrativeStore,
  ProjectBranch,
  RejectWorkspaceArtifactInput,
  UpdateWorkspaceArtifactInput,
  WorkspaceArtifact,
  WorkspaceArtifactType,
  WorkspaceLifecycleState,
  WorkspaceRelation
} from "@narrative-os/contracts";
import { NarrativeAuthorityError } from "@narrative-os/contracts";

export class WorkspaceService {
  readonly #store: NarrativeStore;

  constructor(store: NarrativeStore) {
    this.#store = store;
  }

  createArtifact(input: CreateWorkspaceArtifactInput): WorkspaceArtifact {
    if (!input.title || input.title.trim().length === 0) {
      throw new NarrativeAuthorityError("INVALID_INPUT", "Workspace artifact title cannot be empty");
    }
    return this.#store.createWorkspaceArtifact(input);
  }

  updateArtifact(input: UpdateWorkspaceArtifactInput): WorkspaceArtifact {
    const existing = this.#store.getWorkspaceArtifact(input.id);
    if (!existing) {
      throw new NarrativeAuthorityError("ARTIFACT_NOT_FOUND", `Workspace artifact '${input.id}' not found`);
    }
    if (existing.state === "ARCHIVED") {
      throw new NarrativeAuthorityError("INVALID_LIFECYCLE_STATE", `Cannot update archived artifact '${input.id}'`);
    }
    return this.#store.updateWorkspaceArtifact(input);
  }

  rejectArtifact(input: RejectWorkspaceArtifactInput): WorkspaceArtifact {
    const existing = this.#store.getWorkspaceArtifact(input.id);
    if (!existing) {
      throw new NarrativeAuthorityError("ARTIFACT_NOT_FOUND", `Workspace artifact '${input.id}' not found`);
    }
    if (!input.reason || input.reason.trim().length === 0) {
      throw new NarrativeAuthorityError("INVALID_INPUT", "Rejection reason must be provided");
    }
    return this.#store.rejectWorkspaceArtifact(input);
  }

  archiveArtifact(input: ArchiveWorkspaceArtifactInput): WorkspaceArtifact {
    const existing = this.#store.getWorkspaceArtifact(input.id);
    if (!existing) {
      throw new NarrativeAuthorityError("ARTIFACT_NOT_FOUND", `Workspace artifact '${input.id}' not found`);
    }
    return this.#store.archiveWorkspaceArtifact(input);
  }

  getArtifact(id: string): WorkspaceArtifact | null {
    return this.#store.getWorkspaceArtifact(id);
  }

  listArtifacts(
    scope: ProjectBranch,
    filter?: { type?: WorkspaceArtifactType; state?: WorkspaceLifecycleState }
  ): WorkspaceArtifact[] {
    return this.#store.listWorkspaceArtifacts(scope, filter);
  }

  linkArtifacts(fromArtifactId: string, toArtifactId: string, relationType: string): WorkspaceRelation {
    const from = this.#store.getWorkspaceArtifact(fromArtifactId);
    if (!from) {
      throw new NarrativeAuthorityError("ARTIFACT_NOT_FOUND", `From artifact '${fromArtifactId}' not found`);
    }
    const to = this.#store.getWorkspaceArtifact(toArtifactId);
    if (!to) {
      throw new NarrativeAuthorityError("ARTIFACT_NOT_FOUND", `To artifact '${toArtifactId}' not found`);
    }

    return this.#store.createWorkspaceRelation({
      fromArtifactId,
      toArtifactId,
      relationType
    });
  }

  listRelations(artifactId: string): WorkspaceRelation[] {
    return this.#store.listWorkspaceRelations(artifactId);
  }
}
