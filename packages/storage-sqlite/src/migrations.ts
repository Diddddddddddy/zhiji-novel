import type { DatabaseSync } from "node:sqlite";

export const CURRENT_SCHEMA_VERSION = 49;

type Migration = {
  version: number;
  description: string;
  up: (db: DatabaseSync) => void;
};

const migrations: Migration[] = [
  {
    version: 1,
    description: "Create Narrative Source and Identity authority tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS working_drafts (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          authoring_state TEXT NOT NULL CHECK (authoring_state IN ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED')),
          draft_version INTEGER NOT NULL,
          origin TEXT NOT NULL CHECK (origin IN ('user', 'agent', 'import')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, chapter_id)
        );

        CREATE TABLE IF NOT EXISTS source_revisions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          version_number INTEGER NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          byte_length INTEGER NOT NULL,
          encoding TEXT NOT NULL CHECK (encoding = 'utf8'),
          parent_revision_id TEXT REFERENCES source_revisions(id),
          derived_from_revision_id TEXT REFERENCES source_revisions(id),
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (project_id, branch_id, chapter_id, version_number)
        );

        CREATE TABLE IF NOT EXISTS source_revision_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          state TEXT NOT NULL CHECK (state IN ('ACCEPTED', 'REJECTED')),
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (source_revision_id, state)
        );

        CREATE TABLE IF NOT EXISTS accepted_source_heads (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          accepted_event_id TEXT NOT NULL REFERENCES source_revision_events(event_id),
          accepted_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, chapter_id),
          UNIQUE (source_revision_id)
        );

        CREATE TABLE IF NOT EXISTS evidence_anchors (
          id TEXT PRIMARY KEY,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          start_offset INTEGER NOT NULL,
          end_offset INTEGER NOT NULL,
          quoted_text TEXT NOT NULL,
          quote_hash TEXT NOT NULL,
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          CHECK (start_offset >= 0 AND end_offset >= start_offset)
        );

        CREATE TABLE IF NOT EXISTS entities (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          entity_type TEXT NOT NULL CHECK (entity_type IN ('Character', 'Location', 'Item', 'Faction', 'Organization', 'Secret', 'Event', 'Custom')),
          created_at INTEGER NOT NULL,
          origin_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS entity_identity_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          entity_id TEXT NOT NULL REFERENCES entities(id),
          event_kind TEXT NOT NULL CHECK (event_kind IN ('CREATED', 'RENAMED')),
          display_name TEXT NOT NULL,
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS entity_aliases (
          id TEXT PRIMARY KEY,
          entity_id TEXT NOT NULL REFERENCES entities(id),
          alias TEXT NOT NULL,
          normalized_alias TEXT NOT NULL,
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          UNIQUE (entity_id, normalized_alias)
        );

        CREATE TABLE IF NOT EXISTS entity_secret_identities (
          id TEXT PRIMARY KEY,
          public_entity_id TEXT NOT NULL REFERENCES entities(id),
          secret_entity_id TEXT NOT NULL REFERENCES entities(id),
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          UNIQUE (public_entity_id, secret_entity_id),
          CHECK (public_entity_id <> secret_entity_id)
        );

        CREATE TABLE IF NOT EXISTS entity_lineage_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('MERGED', 'SPLIT', 'SUPERSEDED', 'INVALIDATED')),
          source_entity_id TEXT NOT NULL REFERENCES entities(id),
          target_entity_id TEXT REFERENCES entities(id),
          metadata_json TEXT NOT NULL,
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          origin_json TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mentions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          start_offset INTEGER NOT NULL,
          end_offset INTEGER NOT NULL,
          text TEXT NOT NULL,
          origin_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          CHECK (start_offset >= 0 AND end_offset > start_offset)
        );

        CREATE TABLE IF NOT EXISTS mention_binding_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          mention_id TEXT NOT NULL REFERENCES mentions(id),
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          entity_id TEXT REFERENCES entities(id),
          state TEXT NOT NULL CHECK (state IN ('BOUND', 'SUPERSEDED', 'INVALIDATED')),
          evidence_anchor_id TEXT REFERENCES evidence_anchors(id),
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          origin_json TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS authority_proposals (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('ENTITY', 'ALIAS', 'MENTION_BINDING', 'LINEAGE')),
          payload_json TEXT NOT NULL,
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS idempotency_keys (
          operation_id TEXT PRIMARY KEY,
          operation_kind TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
    }
  },
  {
    version: 2,
    description: "Add authority lookup indexes without changing history",
    up: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_source_revisions_scope
          ON source_revisions(project_id, branch_id, chapter_id, version_number);
        CREATE INDEX IF NOT EXISTS idx_source_revision_events_revision
          ON source_revision_events(source_revision_id, sequence);
        CREATE INDEX IF NOT EXISTS idx_evidence_anchors_revision
          ON evidence_anchors(source_revision_id, start_offset, end_offset);
        CREATE INDEX IF NOT EXISTS idx_entities_scope
          ON entities(project_id, branch_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_entity_aliases_entity
          ON entity_aliases(entity_id, normalized_alias);
        CREATE INDEX IF NOT EXISTS idx_entity_lineage_source
          ON entity_lineage_events(source_entity_id, sequence);
        CREATE INDEX IF NOT EXISTS idx_entity_lineage_target
          ON entity_lineage_events(target_entity_id, sequence);
        CREATE INDEX IF NOT EXISTS idx_mentions_revision
          ON mentions(source_revision_id, start_offset, end_offset);
        CREATE INDEX IF NOT EXISTS idx_mention_bindings_mention
          ON mention_binding_events(mention_id, sequence);
      `);
    }
  },
  {
    version: 3,
    description: "Create W1-L02 Narrative Compiler and Candidate Bundle tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS candidate_bundles (
          id TEXT PRIMARY KEY,
          compile_operation_id TEXT NOT NULL,
          source_revision_id TEXT REFERENCES source_revisions(id),
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT,
          is_preview INTEGER NOT NULL CHECK (is_preview IN (0, 1)),
          lifecycle_state TEXT NOT NULL,
          provenance_json TEXT NOT NULL,
          mentions_json TEXT NOT NULL,
          entities_json TEXT NOT NULL,
          hard_canon_candidates_json TEXT NOT NULL,
          soft_semantic_assertions_json TEXT NOT NULL,
          knowledge_candidates_json TEXT NOT NULL,
          temporal_candidates_json TEXT NOT NULL,
          findings_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS changeset_proposals (
          id TEXT PRIMARY KEY,
          compile_operation_id TEXT NOT NULL,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          hard_canon_candidates_json TEXT NOT NULL,
          soft_semantic_assertions_json TEXT NOT NULL,
          identity_bindings_json TEXT NOT NULL,
          retained_warnings_json TEXT NOT NULL,
          unresolved_findings_json TEXT NOT NULL,
          is_eligible_for_commit INTEGER NOT NULL CHECK (is_eligible_for_commit IN (0, 1)),
          is_preview INTEGER NOT NULL CHECK (is_preview IN (0, 1)),
          provenance_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_candidate_bundles_op
          ON candidate_bundles(compile_operation_id);
        CREATE INDEX IF NOT EXISTS idx_candidate_bundles_rev
          ON candidate_bundles(source_revision_id);
        CREATE INDEX IF NOT EXISTS idx_changeset_proposals_rev
          ON changeset_proposals(source_revision_id);
      `);
    }
  },
  {
    version: 4,
    description: "Create W1-L03 Canon Event Ledger, Narrative Revisions, and Hard State tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS narrative_revisions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          revision_number INTEGER NOT NULL,
          parent_revision_id TEXT REFERENCES narrative_revisions(id),
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          changeset_proposal_id TEXT NOT NULL REFERENCES changeset_proposals(id),
          canon_event_ids_json TEXT NOT NULL,
          activated_at INTEGER NOT NULL,
          actor_json TEXT NOT NULL,
          provenance_json TEXT NOT NULL,
          UNIQUE (project_id, branch_id, revision_number)
        );

        CREATE TABLE IF NOT EXISTS active_narrative_revisions (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          active_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          activated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id)
        );

        CREATE TABLE IF NOT EXISTS canon_events (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          narrative_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          sequence INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          boundary_chapter_id TEXT NOT NULL,
          boundary_order_key INTEGER NOT NULL,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          evidence_anchor_ids_json TEXT NOT NULL,
          changeset_proposal_id TEXT NOT NULL REFERENCES changeset_proposals(id),
          authority_basis TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS hard_state_snapshots (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          narrative_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          reducer_version TEXT NOT NULL,
          state_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (project_id, branch_id, narrative_revision_id, reducer_version)
        );

        CREATE INDEX IF NOT EXISTS idx_canon_events_rev
          ON canon_events(narrative_revision_id, sequence);
        CREATE INDEX IF NOT EXISTS idx_canon_events_scope
          ON canon_events(project_id, branch_id, sequence);
        CREATE INDEX IF NOT EXISTS idx_narrative_revisions_scope
          ON narrative_revisions(project_id, branch_id, revision_number);
      `);
    }
  },
  {
    version: 5,
    description: "Create W1-L04 Dependency Edges, Retcon, Restoration, and Impact tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dependency_edges (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          upstream_id TEXT NOT NULL,
          upstream_kind TEXT NOT NULL,
          downstream_id TEXT NOT NULL,
          downstream_kind TEXT NOT NULL,
          edge_kind TEXT NOT NULL,
          reason TEXT NOT NULL,
          scope TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS retcon_decisions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          base_narrative_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          target_scope TEXT NOT NULL,
          rationale TEXT NOT NULL,
          initiating_source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          preview_impact_report_id TEXT,
          resulting_narrative_revision_id TEXT REFERENCES narrative_revisions(id),
          actor_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS restoration_decisions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          restore_from_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          current_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          rationale TEXT NOT NULL,
          new_source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          resulting_narrative_revision_id TEXT REFERENCES narrative_revisions(id),
          actor_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS impact_reports (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          base_revision_id TEXT,
          target_revision_id TEXT NOT NULL,
          is_preview INTEGER NOT NULL CHECK (is_preview IN (0, 1)),
          delta_json TEXT NOT NULL,
          items_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_dep_edges_upstream
          ON dependency_edges(project_id, branch_id, upstream_id);
        CREATE INDEX IF NOT EXISTS idx_dep_edges_downstream
          ON dependency_edges(project_id, branch_id, downstream_id);
        CREATE INDEX IF NOT EXISTS idx_impact_reports_rev
          ON impact_reports(project_id, branch_id, target_revision_id);
      `);
    }
  },
  {
    version: 6,
    description: "Create compiler_attestations table for cryptographic compiler authority verification",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS compiler_attestations (
          proposal_id TEXT PRIMARY KEY,
          bundle_id TEXT NOT NULL UNIQUE,
          compile_operation_id TEXT NOT NULL UNIQUE,
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          material_digest TEXT NOT NULL,
          signature TEXT NOT NULL,
          signer_key_id TEXT NOT NULL,
          issued_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_compiler_attestations_bundle
          ON compiler_attestations(bundle_id);
        CREATE INDEX IF NOT EXISTS idx_compiler_attestations_op
          ON compiler_attestations(compile_operation_id);
      `);
    }
  },
  {
    version: 7,
    description: "Create Creative Workspace and Design Authority tables (W2-L01)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS workspace_artifacts (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          state TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          entity_refs_json TEXT NOT NULL,
          research_source_json TEXT,
          rejection_reason TEXT,
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_workspace_artifacts_scope
          ON workspace_artifacts(project_id, branch_id, state);

        CREATE TABLE IF NOT EXISTS workspace_relations (
          id TEXT PRIMARY KEY,
          from_artifact_id TEXT NOT NULL REFERENCES workspace_artifacts(id),
          to_artifact_id TEXT NOT NULL REFERENCES workspace_artifacts(id),
          relation_type TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_workspace_relations_from
          ON workspace_relations(from_artifact_id);

        CREATE TABLE IF NOT EXISTS promotion_proposals (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          source_artifact_ids_json TEXT NOT NULL,
          target_domain TEXT NOT NULL CHECK (target_domain IN ('DESIGN', 'PLAN')),
          proposed_payload_json TEXT NOT NULL,
          validation_status TEXT NOT NULL CHECK (validation_status IN ('PENDING', 'VALID', 'INVALID')),
          validation_findings_json TEXT,
          author_decision_id TEXT,
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS design_proposals (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          base_revision_id TEXT,
          change_set_json TEXT NOT NULL,
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL CHECK (status IN ('PROPOSED', 'ACCEPTED', 'REJECTED')),
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS design_revisions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          revision_number INTEGER NOT NULL,
          parent_revision_id TEXT REFERENCES design_revisions(id),
          artifacts_json TEXT NOT NULL,
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          is_current_accepted INTEGER NOT NULL DEFAULT 0,
          UNIQUE (project_id, branch_id, revision_number)
        );
        CREATE INDEX IF NOT EXISTS idx_design_revisions_current
          ON design_revisions(project_id, branch_id, is_current_accepted);
      `);
    }
  },
  {
    version: 8,
    description: "Create Plan Authority, Graph, and Alternatives tables (W2-L02)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS plan_proposals (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          base_revision_id TEXT,
          change_set_json TEXT NOT NULL,
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL CHECK (status IN ('PROPOSED', 'ACCEPTED', 'REJECTED')),
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS plan_revisions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          revision_number INTEGER NOT NULL,
          parent_revision_id TEXT REFERENCES plan_revisions(id),
          book_contract_json TEXT NOT NULL,
          volume_contracts_json TEXT NOT NULL,
          story_arcs_json TEXT NOT NULL,
          plot_nodes_json TEXT NOT NULL,
          chapter_contracts_json TEXT NOT NULL,
          maturity TEXT NOT NULL,
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          is_current_accepted INTEGER NOT NULL DEFAULT 0,
          UNIQUE (project_id, branch_id, revision_number)
        );
        CREATE INDEX IF NOT EXISTS idx_plan_revisions_current
          ON plan_revisions(project_id, branch_id, is_current_accepted);

        CREATE TABLE IF NOT EXISTS plan_alternatives (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          base_plan_revision_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          overlay_change_set_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('DRAFT', 'PROMOTED', 'REJECTED')),
          actor_kind TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
    }
  },
  {
    version: 9,
    description: "Create Realization and Plan Drift tables (W2-L02)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS realization_reports (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          plan_revision_id TEXT NOT NULL,
          canon_revision_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          chapter_number INTEGER NOT NULL,
          chapter_realizations_json TEXT NOT NULL,
          plot_realizations_json TEXT NOT NULL,
          arc_realizations_json TEXT NOT NULL,
          volume_realizations_json TEXT NOT NULL,
          book_realization_json TEXT NOT NULL,
          computed_at INTEGER NOT NULL,
          UNIQUE (project_id, branch_id, plan_revision_id, canon_revision_id, chapter_id)
        );

        CREATE TABLE IF NOT EXISTS plan_drift_reports (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          plan_revision_id TEXT NOT NULL,
          canon_revision_id TEXT NOT NULL,
          chapter_number INTEGER NOT NULL,
          drift_status TEXT NOT NULL,
          diverged_plot_node_ids_json TEXT NOT NULL,
          unplanned_plot_node_ids_json TEXT NOT NULL,
          invalidated_future_plot_node_ids_json TEXT NOT NULL,
          affected_narrative_region_json TEXT NOT NULL,
          recommended_disposition TEXT NOT NULL,
          explanation TEXT NOT NULL,
          disposition TEXT,
          disposition_actor_kind TEXT,
          disposition_actor_id TEXT,
          disposition_operation_id TEXT,
          disposition_note TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_plan_drift_scope
          ON plan_drift_reports(project_id, branch_id, plan_revision_id, canon_revision_id);
      `);
    }
  },
  {
    version: 10,
    description: "Create Temporal Events and Epistemic Knowledge tables (W2-L03)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS temporal_events (
          event_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          canon_revision_id TEXT NOT NULL,
          precision TEXT NOT NULL,
          time_value TEXT,
          label TEXT,
          relative_anchor_event_id TEXT,
          offset_relation TEXT,
          disclosure_chapter_id TEXT NOT NULL,
          disclosure_offset INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_temporal_events_scope
          ON temporal_events(project_id, branch_id, canon_revision_id);

        CREATE TABLE IF NOT EXISTS character_knowledge_projections (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          canon_revision_id TEXT NOT NULL,
          character_entity_id TEXT NOT NULL,
          proposition_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('UNKNOWN', 'SUSPECTS', 'BELIEVES', 'KNOWS', 'MISUNDERSTANDS')),
          effective_chapter_id TEXT,
          source_canon_event_id TEXT,
          provenance_json TEXT,
          UNIQUE (project_id, branch_id, canon_revision_id, character_entity_id, proposition_id)
        );
        CREATE INDEX IF NOT EXISTS idx_char_knowledge_query
          ON character_knowledge_projections(project_id, branch_id, character_entity_id, canon_revision_id);

        CREATE TABLE IF NOT EXISTS reader_knowledge_projections (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          canon_revision_id TEXT NOT NULL,
          proposition_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('UNKNOWN', 'SUSPECTS', 'BELIEVES', 'KNOWS', 'MISUNDERSTANDS')),
          disclosed_at_chapter_id TEXT NOT NULL,
          evidence_anchor_id TEXT,
          provenance_json TEXT,
          UNIQUE (project_id, branch_id, canon_revision_id, proposition_id)
        );
        CREATE INDEX IF NOT EXISTS idx_reader_knowledge_query
          ON reader_knowledge_projections(project_id, branch_id, canon_revision_id);
      `);
    }
  },
  {
    version: 11,
    description: "Create Context Cache table (W2-L04)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS context_cache (
          cache_key TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          canon_revision_id TEXT,
          design_revision_id TEXT,
          plan_revision_id TEXT,
          knowledge_version INTEGER,
          boundary_chapter_id TEXT NOT NULL,
          profile TEXT NOT NULL,
          package_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_context_cache_scope
          ON context_cache(project_id, branch_id, canon_revision_id);
      `);
    }
  },
  {
    version: 12,
    description: "Create Durable Operations, Checkpoints, and Operation Events runtime tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS durable_operations (
          operation_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          task_type TEXT NOT NULL,
          role TEXT NOT NULL,
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          task_description TEXT NOT NULL,
          parent_operation_id TEXT,
          canon_revision_id TEXT,
          design_revision_id TEXT,
          plan_revision_id TEXT,
          source_revision_id TEXT,
          context_fingerprint TEXT,
          idempotency_key TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'PAUSED', 'WAITING_FOR_REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED', 'STALE')),
          final_output_json TEXT,
          failure_reason TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_operations_scope
          ON durable_operations(project_id, branch_id, status);

        CREATE TABLE IF NOT EXISTS operation_events (
          operation_id TEXT NOT NULL,
          sequence INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT,
          related_artifact_id TEXT,
          related_tool_name TEXT,
          timestamp INTEGER NOT NULL,
          PRIMARY KEY (operation_id, sequence)
        );

        CREATE TABLE IF NOT EXISTS operation_checkpoints (
          checkpoint_id TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL,
          step_index INTEGER NOT NULL,
          current_role TEXT NOT NULL,
          completed_effects_json TEXT NOT NULL,
          generated_artifacts_json TEXT NOT NULL,
          pending_tasks_json TEXT NOT NULL,
          pending_review_state_json TEXT,
          bound_revision_fingerprint TEXT NOT NULL,
          last_durable_event_sequence INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS idempotent_side_effects (
          idempotency_key TEXT PRIMARY KEY,
          operation_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
    }
  },
  {
    version: 13,
    description: "Bind durable operations to narrative chapter and context fingerprint",
    up: (db) => {
      db.exec(`
        ALTER TABLE durable_operations ADD COLUMN chapter_id TEXT;
      `);
      // context_fingerprint was introduced in v12 but the original write
      // path omitted it; no schema change is needed for that existing column.
    }
  },
  {
    version: 14,
    description: "Add immutable W1-L02 v0.2 finding decisions and attestation material version",
    up: (db) => {
      db.exec(`
        ALTER TABLE compiler_attestations ADD COLUMN material_version INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE changeset_proposals ADD COLUMN material_version INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE changeset_proposals ADD COLUMN validation_baseline_json TEXT;
        ALTER TABLE changeset_proposals ADD COLUMN finding_decision_ids_json TEXT;

        CREATE TABLE IF NOT EXISTS compiler_finding_decisions (
          id TEXT PRIMARY KEY,
          finding_id TEXT NOT NULL,
          bundle_id TEXT NOT NULL REFERENCES candidate_bundles(id),
          proposal_id TEXT NOT NULL REFERENCES changeset_proposals(id),
          source_revision_id TEXT NOT NULL REFERENCES source_revisions(id),
          decision_kind TEXT NOT NULL CHECK (decision_kind IN ('AUTHOR_DECISION', 'REVISE_MANUSCRIPT', 'RETCON_INTENTIONAL_CHANGE', 'MARK_AS_SOFT', 'DEFER')),
          detail TEXT NOT NULL,
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          revalidation_status TEXT NOT NULL CHECK (revalidation_status IN ('VALID', 'INVALID', 'PENDING')),
          operation_id TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_compiler_finding_decisions_target
          ON compiler_finding_decisions(bundle_id, proposal_id, finding_id);
      `);
    }
  },
  {
    version: 15,
    description: "Bind W1-L02 decisions to signed target material and persist revalidation",
    up: (db) => {
      db.exec(`
        ALTER TABLE compiler_finding_decisions ADD COLUMN selected_entity_id TEXT REFERENCES entities(id);
        ALTER TABLE compiler_finding_decisions ADD COLUMN target_material_digest TEXT NOT NULL DEFAULT '';
        ALTER TABLE compiler_finding_decisions ADD COLUMN validation_baseline_json TEXT NOT NULL DEFAULT '{"canonRevisionId":null}';
        ALTER TABLE changeset_proposals ADD COLUMN finding_decision_evaluations_json TEXT;
        ALTER TABLE changeset_proposals ADD COLUMN compile_request_fingerprint TEXT;
      `);
    }
  },
  {
    version: 16,
    description: "Add canon event supersessions, project chapters, and post-activation derived work tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS canon_event_supersessions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          superseding_narrative_revision_id TEXT NOT NULL REFERENCES narrative_revisions(id),
          superseded_canon_event_id TEXT NOT NULL REFERENCES canon_events(id),
          target_chapter_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (superseding_narrative_revision_id, superseded_canon_event_id)
        );
        CREATE INDEX IF NOT EXISTS idx_supersessions_lookup
          ON canon_event_supersessions(project_id, branch_id, superseding_narrative_revision_id);

        CREATE TABLE IF NOT EXISTS project_chapters (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          narrative_order INTEGER NOT NULL,
          title TEXT,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, chapter_id),
          UNIQUE (project_id, branch_id, narrative_order)
        );

        CREATE TABLE IF NOT EXISTS derived_work_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          narrative_revision_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('IMPACT', 'KNOWLEDGE', 'REALIZATION', 'CONTEXT_INVALIDATION')),
          status TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
          attempts INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          processed_at INTEGER,
          created_at INTEGER NOT NULL,
          UNIQUE (project_id, branch_id, narrative_revision_id, kind)
        );
        CREATE INDEX IF NOT EXISTS idx_derived_work_status
          ON derived_work_items(project_id, branch_id, status);
      `);
    }
  },
  {
    version: 17,
    description: "Enrich idempotent side effects with request payload, artifact reference, and execution status",
    up: (db) => {
      db.exec(`
        ALTER TABLE idempotent_side_effects ADD COLUMN request_json TEXT;
        ALTER TABLE idempotent_side_effects ADD COLUMN artifact_id TEXT;
        ALTER TABLE idempotent_side_effects ADD COLUMN status TEXT NOT NULL DEFAULT 'COMMITTED';
        CREATE INDEX IF NOT EXISTS idx_side_effects_op_tool ON idempotent_side_effects(operation_id, tool_name);
      `);
    }
  },
  {
    version: 18,
    description: "Create Review Items and Author Decisions tables with durable commands and identity tracking",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS review_items (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT,
          base_revision_id TEXT,
          operation_id TEXT,
          source_actor_kind TEXT NOT NULL CHECK (source_actor_kind IN ('user', 'agent')),
          source_actor_id TEXT NOT NULL,
          source_role TEXT,
          title TEXT NOT NULL,
          semantic_summary TEXT NOT NULL,
          is_blocking INTEGER NOT NULL,
          available_actions_json TEXT NOT NULL,
          findings_json TEXT,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'RESOLVED')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS review_decisions (
          id TEXT PRIMARY KEY,
          review_item_id TEXT NOT NULL REFERENCES review_items(id),
          actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'agent')),
          actor_id TEXT NOT NULL,
          action TEXT NOT NULL CHECK (action IN ('ACCEPT', 'REJECT', 'RESOLVE_FINDING')),
          status TEXT NOT NULL CHECK (status IN ('RECEIVED', 'APPLYING', 'APPLIED', 'FINALIZED', 'REJECTED')),
          reason TEXT,
          resolution_json TEXT,
          authority_result_id TEXT,
          operation_id TEXT,
          error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_review_items_scope_status ON review_items(project_id, branch_id, status);
        CREATE INDEX IF NOT EXISTS idx_review_decisions_item ON review_decisions(review_item_id);
      `);

      try {
        const rows = db.prepare(`SELECT id, project_id, branch_id, content, state, created_at, updated_at FROM workspace_artifacts WHERE tags LIKE '%review_item%'`).all() as Array<{
          id: string;
          project_id: string;
          branch_id: string;
          content: string;
          state: string;
          created_at: number;
          updated_at: number;
        }>;
        for (const row of rows) {
          try {
            const item = JSON.parse(row.content);
            if (item && item.id && item.type) {
              const status = row.state === "ARCHIVED" ? "ACCEPTED" : row.state === "REJECTED" ? "REJECTED" : "PENDING";
              db.prepare(`
                INSERT OR IGNORE INTO review_items (
                  id, type, target_id, project_id, branch_id, chapter_id,
                  base_revision_id, operation_id, source_actor_kind, source_actor_id,
                  source_role, title, semantic_summary, is_blocking,
                  available_actions_json, findings_json, payload_json, status,
                  created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(
                item.id,
                item.type,
                String(item.payload?.proposalId ?? item.payload?.sourceRevisionId ?? item.id),
                row.project_id,
                row.branch_id,
                item.scope?.chapterId ?? null,
                item.baseRevisionId ?? null,
                item.operationId ?? null,
                item.sourceActor?.kind ?? "agent",
                item.sourceActor?.id ?? "system",
                item.sourceRole ?? null,
                item.title ?? "Review Item",
                item.semanticSummary ?? "",
                item.isBlocking ? 1 : 0,
                JSON.stringify(item.availableActions ?? ["ACCEPT", "REJECT"]),
                item.findings ? JSON.stringify(item.findings) : null,
                JSON.stringify(item.payload ?? {}),
                status,
                Number(row.created_at ?? Date.now()),
                Number(row.updated_at ?? Date.now())
              );
            }
          } catch {
            // Ignore parse errors on corrupted artifacts
          }
        }
      } catch {
        // workspace_artifacts may not exist
      }
    }
  },
  {
    version: 19,
    description: "Create project directory and atomically persist rich draft documents",
    up: (db) => {
      db.exec(`
        ALTER TABLE working_drafts ADD COLUMN editor_json TEXT;
        ALTER TABLE working_drafts ADD COLUMN document_format_version TEXT NOT NULL DEFAULT 'tiptap-json-v1';

        CREATE TABLE IF NOT EXISTS narrative_projects (
          project_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS narrative_branches (
          project_id TEXT NOT NULL REFERENCES narrative_projects(project_id),
          branch_id TEXT NOT NULL,
          name TEXT NOT NULL,
          is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
          created_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_narrative_default_branch
          ON narrative_branches(project_id) WHERE is_default = 1;
        CREATE TABLE IF NOT EXISTS legacy_object_mappings (
          source_system TEXT NOT NULL,
          external_type TEXT NOT NULL,
          external_id TEXT NOT NULL,
          target_type TEXT NOT NULL,
          target_id TEXT NOT NULL,
          source_version TEXT NOT NULL DEFAULT '',
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          PRIMARY KEY (source_system, external_type, external_id, source_version)
        );
        CREATE TABLE IF NOT EXISTS runtime_command_results (
          request_id TEXT PRIMARY KEY,
          command_kind TEXT NOT NULL,
          request_json TEXT NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        INSERT OR IGNORE INTO narrative_projects(project_id, name, created_at, updated_at)
        SELECT project_id, project_id, MIN(created_at), MAX(created_at) FROM (
          SELECT project_id, created_at FROM working_drafts
          UNION ALL SELECT project_id, created_at FROM source_revisions
          UNION ALL SELECT project_id, created_at FROM project_chapters
        ) GROUP BY project_id;
        INSERT OR IGNORE INTO narrative_branches(project_id, branch_id, name, is_default, created_at)
        SELECT project_id, branch_id, branch_id,
          CASE WHEN branch_id = 'main' THEN 1 ELSE 0 END,
          MIN(created_at)
        FROM (
          SELECT project_id, branch_id, created_at FROM working_drafts
          UNION ALL SELECT project_id, branch_id, created_at FROM source_revisions
          UNION ALL SELECT project_id, branch_id, created_at FROM project_chapters
        ) GROUP BY project_id, branch_id;
      `);
      const projects = db.prepare(`SELECT project_id FROM narrative_projects
        WHERE project_id NOT IN (SELECT project_id FROM narrative_branches WHERE is_default = 1)`).all() as Array<{ project_id: string }>;
      for (const project of projects) {
        const first = db.prepare(`SELECT branch_id FROM narrative_branches WHERE project_id = ? ORDER BY created_at, branch_id LIMIT 1`)
          .get(project.project_id) as { branch_id?: string } | undefined;
        if (first?.branch_id) {
          db.prepare(`UPDATE narrative_branches SET is_default = 1 WHERE project_id = ? AND branch_id = ?`)
            .run(project.project_id, first.branch_id);
        }
      }
    }
  },
  {
    version: 20,
    description: "Add Runtime-owned project shelf metadata",
    up: (db) => {
      db.exec(`
        CREATE TABLE project_metadata (
          project_id TEXT PRIMARY KEY REFERENCES narrative_projects(project_id),
          display_title TEXT NOT NULL,
          cover_asset_ref TEXT,
          genre TEXT,
          tags_json TEXT NOT NULL DEFAULT '[]',
          synopsis TEXT,
          target_word_count INTEGER CHECK (target_word_count IS NULL OR target_word_count >= 0),
          lifecycle_status TEXT NOT NULL DEFAULT 'DRAFTING'
            CHECK (lifecycle_status IN ('DRAFTING', 'PAUSED', 'COMPLETED', 'ARCHIVED')),
          last_opened_at INTEGER,
          updated_at INTEGER NOT NULL
        );
        INSERT INTO project_metadata(project_id, display_title, tags_json, lifecycle_status, updated_at)
        SELECT project_id, name, '[]', 'DRAFTING', updated_at FROM narrative_projects;
      `);
    }
  },
  {
    version: 21,
    description: "Add runtime-owned versioned prompt registry",
    up: (db) => {
      db.exec(`
        CREATE TABLE prompt_revisions (
          prompt_revision_id TEXT PRIMARY KEY,
          prompt_key TEXT NOT NULL,
          layer_kind TEXT NOT NULL CHECK (layer_kind IN ('BASE_SYSTEM', 'ROLE_OVERLAY', 'RUNTIME_INJECTION_TEMPLATE', 'TASK_TEMPLATE', 'STYLE_PRESET')),
          role TEXT,
          version INTEGER NOT NULL,
          content TEXT NOT NULL,
          digest TEXT NOT NULL,
          required_variables_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
          parent_revision_id TEXT REFERENCES prompt_revisions(prompt_revision_id),
          created_by_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(prompt_key, version)
        );
        CREATE INDEX prompt_revisions_key_created_at ON prompt_revisions(prompt_key, created_at DESC);
        CREATE TABLE prompt_active_heads (
          prompt_key TEXT PRIMARY KEY,
          active_revision_id TEXT NOT NULL REFERENCES prompt_revisions(prompt_revision_id),
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE agent_run_provenance (
          operation_id TEXT PRIMARY KEY REFERENCES durable_operations(operation_id),
          model_profile_id TEXT,
          provider_id TEXT,
          model_id TEXT,
          prompt_bundle_json TEXT NOT NULL,
          prompt_digest TEXT NOT NULL,
          context_fingerprint TEXT,
          created_at INTEGER NOT NULL
        );
      `);
    }
  },
  {
    version: 22,
    description: "Add agent console grouping and durable turn history",
    up: (db) => {
      db.exec(`
        CREATE TABLE agent_console_sessions (
          session_id TEXT PRIMARY KEY,
          project_id TEXT,
          branch_id TEXT,
          title TEXT NOT NULL,
          active_role TEXT NOT NULL,
          model_profile_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX agent_console_sessions_scope ON agent_console_sessions(project_id, branch_id, updated_at DESC);
        CREATE TABLE agent_console_turns (
          turn_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES agent_console_sessions(session_id),
          operation_id TEXT NOT NULL REFERENCES durable_operations(operation_id),
          user_text TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(operation_id)
        );
        CREATE INDEX agent_console_turns_session ON agent_console_turns(session_id, created_at);
      `);
    }
  },
  {
    version: 23,
    description: "Add Pi session registry for workspace-level grouping",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pi_session_registry (
          session_id TEXT PRIMARY KEY,
          pi_session_ref TEXT NOT NULL UNIQUE,
          project_id TEXT,
          branch_id TEXT,
          title TEXT NOT NULL,
          default_role TEXT,
          model_profile_id TEXT,
          resource_root TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_opened_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS pi_session_registry_scope ON pi_session_registry(project_id, branch_id, updated_at DESC);
      `);
    }
  },
  {
    version: 24,
    description: "Add Narrative retrieval index documents and FTS5 virtual table (W5-L05)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS narrative_search_documents (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          namespace TEXT NOT NULL,
          authority_id TEXT NOT NULL,
          revision_id TEXT,
          chapter_id TEXT,
          order_key INTEGER,
          entity_ids_json TEXT NOT NULL,
          arc_ids_json TEXT NOT NULL,
          plot_ids_json TEXT NOT NULL,
          evidence_anchor_ids_json TEXT NOT NULL,
          visibility_metadata_json TEXT,
          content_hash TEXT NOT NULL,
          title TEXT NOT NULL,
          summary TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_search_docs_scope ON narrative_search_documents(project_id, branch_id, namespace);
        CREATE INDEX IF NOT EXISTS idx_search_docs_authority ON narrative_search_documents(project_id, branch_id, authority_id);
        CREATE INDEX IF NOT EXISTS idx_search_docs_revision ON narrative_search_documents(project_id, branch_id, revision_id);
        CREATE INDEX IF NOT EXISTS idx_search_docs_hash ON narrative_search_documents(id, content_hash);

        CREATE VIRTUAL TABLE IF NOT EXISTS narrative_search_fts USING fts5(
          document_id UNINDEXED,
          title,
          summary,
          body,
          tokenize = 'trigram'
        );
      `);
    }
  },
  {
    version: 25,
    description: "Create derived narrative graph tables and indexes (Wave 05 - W5-L06)",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS narrative_graph_nodes (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          node_class TEXT NOT NULL,
          authority_id TEXT NOT NULL,
          revision_id TEXT,
          chapter_id TEXT,
          order_key INTEGER,
          title TEXT NOT NULL,
          label TEXT NOT NULL,
          metadata_json TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_graph_nodes_scope ON narrative_graph_nodes(project_id, branch_id, node_class);
        CREATE INDEX IF NOT EXISTS idx_graph_nodes_auth ON narrative_graph_nodes(project_id, branch_id, authority_id);
        CREATE INDEX IF NOT EXISTS idx_graph_nodes_rev ON narrative_graph_nodes(project_id, branch_id, revision_id);

        CREATE TABLE IF NOT EXISTS narrative_graph_edges (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          source_node_id TEXT NOT NULL,
          target_node_id TEXT NOT NULL,
          edge_class TEXT NOT NULL,
          edge_kind TEXT NOT NULL,
          confidence TEXT NOT NULL CHECK (confidence IN ('DETERMINISTIC', 'EXPLICIT_TEXT', 'INFERRED')),
          weight REAL DEFAULT 1.0,
          metadata_json TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_graph_edges_source ON narrative_graph_edges(project_id, branch_id, source_node_id);
        CREATE INDEX IF NOT EXISTS idx_graph_edges_target ON narrative_graph_edges(project_id, branch_id, target_node_id);
        CREATE INDEX IF NOT EXISTS idx_graph_edges_class ON narrative_graph_edges(project_id, branch_id, edge_class);
        CREATE INDEX IF NOT EXISTS idx_graph_edges_kind ON narrative_graph_edges(project_id, branch_id, edge_kind);
      `);
    }
  },
  {
    version: 26,
    description: "Persist Working Context snapshots and two-phase Narrative artifacts",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS working_context_snapshots (
          snapshot_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          surface TEXT NOT NULL,
          focused_object_type TEXT,
          focused_object_id TEXT,
          base_revisions_json TEXT NOT NULL,
          working_version INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          structured_state_json TEXT NOT NULL,
          summary TEXT,
          created_at INTEGER NOT NULL,
          retention_class TEXT NOT NULL DEFAULT 'RECENT'
        );
        CREATE INDEX IF NOT EXISTS idx_working_context_scope
          ON working_context_snapshots(project_id, branch_id, surface, working_version DESC);
        CREATE INDEX IF NOT EXISTS idx_working_context_created
          ON working_context_snapshots(project_id, branch_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS narrative_artifacts (
          artifact_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          operation_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          state TEXT NOT NULL,
          base_snapshot_id TEXT,
          base_working_version INTEGER,
          base_revisions_json TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_narrative_artifacts_session
          ON narrative_artifacts(session_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_narrative_artifacts_state
          ON narrative_artifacts(state, updated_at DESC);

        CREATE TABLE IF NOT EXISTS artifact_apply_attempts (
          apply_id TEXT PRIMARY KEY,
          artifact_id TEXT NOT NULL REFERENCES narrative_artifacts(artifact_id),
          state TEXT NOT NULL,
          preparation_json TEXT NOT NULL,
          result_snapshot_id TEXT,
          result_working_version INTEGER,
          result_content_hash TEXT,
          message TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_artifact_apply_attempts_artifact
          ON artifact_apply_attempts(artifact_id, created_at DESC);
      `);
    }
  },
  {
    version: 27,
    description: "Persist author corrections for semantic interpretations",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS semantic_interpretation_overrides (
          override_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          source_content_hash TEXT NOT NULL,
          source_span_json TEXT NOT NULL,
          candidate_kind TEXT NOT NULL,
          candidate_fingerprint TEXT NOT NULL,
          correction_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(project_id, branch_id, source_content_hash, candidate_fingerprint)
        );
        CREATE INDEX IF NOT EXISTS idx_semantic_overrides_hash
          ON semantic_interpretation_overrides(project_id, branch_id, source_content_hash);
      `);
    }
  },
  {
    version: 28,
    description: "Persist rebuildable Graph and Search projection build state",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS derived_projection_builds (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          projection_kind TEXT NOT NULL CHECK (projection_kind IN ('GRAPH', 'SEARCH')),
          namespace TEXT,
          authority_fingerprint TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'READY', 'FAILED', 'STALE')),
          error TEXT,
          started_at INTEGER,
          completed_at INTEGER,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, projection_kind, namespace)
        );
        CREATE INDEX IF NOT EXISTS idx_derived_projection_status
          ON derived_projection_builds(project_id, branch_id, status, updated_at DESC);
      `);
    }
  },
  {
    version: 29,
    description: "Persist semantic chapter audit runs",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chapter_audit_runs (
          audit_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          draft_snapshot_id TEXT NOT NULL,
          draft_content_hash TEXT NOT NULL,
          report_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chapter_audit_scope
          ON chapter_audit_runs(project_id, branch_id, chapter_id, created_at DESC);
      `);
    }
  },
  {
    version: 30,
    description: "Persist Pi formal TaskBinding execution boundaries for restart recovery",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pi_task_bindings (
          task_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES pi_session_registry(session_id) ON DELETE CASCADE,
          binding_json TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'COMPLETED', 'FAILED')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pi_task_bindings_session
          ON pi_task_bindings(session_id, updated_at DESC);
      `);
    }
  },
  {
    version: 31,
    description: "Bind semantic corrections to the accepted SourceRevision when carried forward",
    up: (db) => {
      db.exec(`ALTER TABLE semantic_interpretation_overrides ADD COLUMN source_revision_id TEXT;`);
    }
  },
  {
    version: 32,
    description: "Persist server-owned artifact apply receipt identity",
    up: (db) => {
      db.exec(`
        ALTER TABLE artifact_apply_attempts ADD COLUMN receipt_id TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_artifact_apply_attempts_receipt
          ON artifact_apply_attempts(receipt_id) WHERE receipt_id IS NOT NULL;
      `);
    }
  },
  {
    version: 33,
    description: "Bind semantic corrections to an analysis run and candidate interpretation",
    up: (db) => {
      db.exec(`
        ALTER TABLE semantic_interpretation_overrides ADD COLUMN analysis_run_id TEXT;
        ALTER TABLE semantic_interpretation_overrides ADD COLUMN candidate_id TEXT;
        ALTER TABLE semantic_interpretation_overrides ADD COLUMN interpretation_version TEXT;
        CREATE INDEX IF NOT EXISTS idx_semantic_overrides_analysis
          ON semantic_interpretation_overrides(project_id, branch_id, analysis_run_id, candidate_id);
      `);
    }
  },
  {
    version: 34,
    description: "Persist complete non-authoritative apply and task recovery state",
    up: (db) => {
      db.exec(`
        ALTER TABLE artifact_apply_attempts ADD COLUMN target_surface TEXT;
        ALTER TABLE artifact_apply_attempts ADD COLUMN target_object_type TEXT;
        ALTER TABLE artifact_apply_attempts ADD COLUMN target_object_id TEXT;
        ALTER TABLE artifact_apply_attempts ADD COLUMN selection_hash TEXT;
        ALTER TABLE artifact_apply_attempts ADD COLUMN expected_result_content_hash TEXT;
        ALTER TABLE artifact_apply_attempts ADD COLUMN expected_result_working_version INTEGER;
        ALTER TABLE artifact_apply_attempts ADD COLUMN result_working_copy_id TEXT;
        ALTER TABLE pi_task_bindings ADD COLUMN execution_id TEXT;
        ALTER TABLE pi_task_bindings ADD COLUMN checkpoint_json TEXT;

        CREATE TABLE IF NOT EXISTS artifact_working_copies (
          working_copy_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          surface TEXT NOT NULL,
          target_object_type TEXT NOT NULL,
          target_object_id TEXT NOT NULL,
          working_version INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          state_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(project_id, branch_id, surface, target_object_type, target_object_id, working_version)
        );
        CREATE INDEX IF NOT EXISTS idx_artifact_working_copies_scope
          ON artifact_working_copies(project_id, branch_id, surface, target_object_id, updated_at DESC);
      `);
    }
  },
  {
    version: 35,
    description: "Separate requested and last-successful derived projection baselines",
    up: (db) => {
      db.exec(`
        ALTER TABLE derived_projection_builds ADD COLUMN successful_authority_fingerprint TEXT;
        ALTER TABLE derived_projection_builds ADD COLUMN last_successful_at INTEGER;
      `);
    }
  },
  {
    version: 36,
    description: "Persist semantic audit inputs, coverage segments, and correction lineage",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS semantic_analysis_sources (
          analysis_run_id TEXT NOT NULL REFERENCES chapter_audit_runs(audit_id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          source_kind TEXT NOT NULL,
          source_id TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          start_offset INTEGER NOT NULL,
          end_offset INTEGER NOT NULL,
          heading_path_json TEXT NOT NULL,
          text TEXT NOT NULL,
          PRIMARY KEY (analysis_run_id, chunk_index)
        );
        CREATE TABLE IF NOT EXISTS semantic_analysis_coverage (
          analysis_run_id TEXT NOT NULL REFERENCES chapter_audit_runs(audit_id) ON DELETE CASCADE,
          segment_index INTEGER NOT NULL,
          start_offset INTEGER NOT NULL,
          end_offset INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('ANALYZED', 'FAILED', 'UNRESOLVED', 'UNANALYZED')),
          reason TEXT,
          PRIMARY KEY (analysis_run_id, segment_index)
        );
        CREATE TABLE IF NOT EXISTS semantic_correction_lineage (
          override_id TEXT PRIMARY KEY,
          analysis_run_id TEXT NOT NULL,
          candidate_id TEXT NOT NULL,
          parent_override_id TEXT,
          source_content_hash TEXT NOT NULL,
          interpretation_version TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_semantic_analysis_sources_run
          ON semantic_analysis_sources(analysis_run_id, chunk_index);
        CREATE INDEX IF NOT EXISTS idx_semantic_coverage_run
          ON semantic_analysis_coverage(analysis_run_id, segment_index);
      `);
    }
  },
  {
    version: 37,
    description: "Persist versioned semantic extraction cache and projection ownership metadata",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS semantic_analysis_cache (
          cache_key TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          source_content_hash TEXT NOT NULL,
          schema_version TEXT NOT NULL,
          recipe_version TEXT NOT NULL,
          model_profile_id TEXT NOT NULL,
          model_name TEXT NOT NULL,
          correction_version TEXT NOT NULL,
          entity_resolution_version TEXT NOT NULL,
          predicate_registry_version TEXT NOT NULL,
          interpretation_json TEXT,
          state TEXT NOT NULL CHECK (state IN ('READY', 'FAILED')),
          error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_semantic_cache_scope
          ON semantic_analysis_cache(project_id, branch_id, source_content_hash, updated_at DESC);
        CREATE TABLE IF NOT EXISTS derived_projection_ownership (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          projection_kind TEXT NOT NULL,
          owner_key TEXT NOT NULL,
          authority_type TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(project_id, branch_id, projection_kind, owner_key)
        );
      `);
    }
  },
  {
    version: 38,
    description: "Persist non-authority Pi attachments and generic analysis runs",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pi_attachments (
          attachment_id TEXT PRIMARY KEY,
          project_id TEXT,
          branch_id TEXT,
          session_id TEXT,
          file_name TEXT NOT NULL,
          media_type TEXT NOT NULL,
          byte_size INTEGER NOT NULL,
          encoding TEXT NOT NULL,
          raw_bytes_hash TEXT NOT NULL,
          canonical_text_hash TEXT NOT NULL,
          normalized_content TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          deleted_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_pi_attachments_session
          ON pi_attachments(session_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_pi_attachments_project
          ON pi_attachments(project_id, branch_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS generic_analysis_runs (
          run_id TEXT PRIMARY KEY,
          project_id TEXT,
          branch_id TEXT,
          source_id TEXT NOT NULL,
          recipe TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          model_name TEXT,
          report_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_generic_analysis_runs_source
          ON generic_analysis_runs(source_id, created_at DESC);
      `);
    }
  },
  {
    version: 39,
    description: "Normalize nullable derived projection namespaces for unique build-state keys",
    up: (db) => {
      db.exec(`
        CREATE TABLE derived_projection_builds_v39 (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          projection_kind TEXT NOT NULL CHECK (projection_kind IN ('GRAPH', 'SEARCH')),
          namespace TEXT NOT NULL DEFAULT '',
          authority_fingerprint TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'READY', 'FAILED', 'STALE')),
          successful_authority_fingerprint TEXT,
          last_successful_at INTEGER,
          error TEXT,
          started_at INTEGER,
          completed_at INTEGER,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, projection_kind, namespace)
        );

        WITH ranked AS (
          SELECT *,
            ROW_NUMBER() OVER (
              PARTITION BY project_id, branch_id, projection_kind, COALESCE(namespace, '')
              ORDER BY updated_at DESC, rowid DESC
            ) AS row_number,
            FIRST_VALUE(successful_authority_fingerprint) OVER (
              PARTITION BY project_id, branch_id, projection_kind, COALESCE(namespace, '')
              ORDER BY (successful_authority_fingerprint IS NOT NULL) DESC, last_successful_at DESC, updated_at DESC, rowid DESC
            ) AS retained_successful_fingerprint,
            MAX(last_successful_at) OVER (
              PARTITION BY project_id, branch_id, projection_kind, COALESCE(namespace, '')
            ) AS retained_last_successful_at
          FROM derived_projection_builds
        )
        INSERT INTO derived_projection_builds_v39 (
          project_id, branch_id, projection_kind, namespace, authority_fingerprint,
          status, successful_authority_fingerprint, last_successful_at, error,
          started_at, completed_at, updated_at
        )
        SELECT project_id, branch_id, projection_kind, COALESCE(namespace, ''), authority_fingerprint,
          status, retained_successful_fingerprint, retained_last_successful_at, error,
          started_at, completed_at, updated_at
        FROM ranked
        WHERE row_number = 1;

        DROP TABLE derived_projection_builds;
        ALTER TABLE derived_projection_builds_v39 RENAME TO derived_projection_builds;
        CREATE INDEX idx_derived_projection_status
          ON derived_projection_builds(project_id, branch_id, status, updated_at DESC);
      `);
    }
  }
  ,{
    version: 40,
    description: "K01 immutable per-candidate author knowledge decisions",
    up(db) {
      db.exec(`
        CREATE TABLE knowledge_author_decisions (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
          analysis_run_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
          record_json TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE INDEX idx_knowledge_decisions_analysis
          ON knowledge_author_decisions(project_id, branch_id, analysis_run_id, created_at);
        CREATE TRIGGER knowledge_decisions_no_update BEFORE UPDATE ON knowledge_author_decisions
          BEGIN SELECT RAISE(ABORT, 'knowledge author decisions are immutable'); END;
        CREATE TRIGGER knowledge_decisions_no_delete BEFORE DELETE ON knowledge_author_decisions
          BEGIN SELECT RAISE(ABORT, 'knowledge author decisions are immutable'); END;
      `);
    }
  }
  ,{
    version: 41,
    description: "K01 preserve per-event character knowledge history",
    up(db) {
      db.exec(`
        CREATE TABLE character_knowledge_projections_v41 (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch_id TEXT NOT NULL,
          canon_revision_id TEXT NOT NULL, character_entity_id TEXT NOT NULL,
          proposition_id TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('UNKNOWN', 'SUSPECTS', 'BELIEVES', 'KNOWS', 'MISUNDERSTANDS')),
          effective_chapter_id TEXT, source_canon_event_id TEXT, provenance_json TEXT
        );
        INSERT INTO character_knowledge_projections_v41 SELECT * FROM character_knowledge_projections;
        DROP TABLE character_knowledge_projections;
        ALTER TABLE character_knowledge_projections_v41 RENAME TO character_knowledge_projections;
        CREATE INDEX idx_char_knowledge_query
          ON character_knowledge_projections(project_id, branch_id, character_entity_id, canon_revision_id);
      `);
    }
  },
  {
    version: 42,
    description: "Wave 6 L01: add temporal wiki entries, progressions, and dual-track chapter digest overlays",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS temporal_wiki_entries (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          summary_l0 TEXT NOT NULL DEFAULT '',
          content_markdown TEXT NOT NULL DEFAULT '',
          visibility TEXT NOT NULL DEFAULT 'PUBLIC',
          reveal_chapter_order INTEGER,
          safe_summary_prompt TEXT,
          authority_tier TEXT NOT NULL DEFAULT 'CANON',
          linked_design_artifact_id TEXT,
          entity_id TEXT,
          outbound_links_json TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_temporal_wiki_entries_scope
          ON temporal_wiki_entries(project_id, branch_id, category, updated_at DESC);

        CREATE TABLE IF NOT EXISTS temporal_wiki_progressions (
          id TEXT PRIMARY KEY,
          entry_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          chapter_order INTEGER NOT NULL,
          authority_tier TEXT NOT NULL DEFAULT 'DRAFT',
          summary TEXT NOT NULL,
          evidence_quote TEXT,
          source_hash TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE(entry_id, chapter_id, authority_tier),
          FOREIGN KEY(entry_id) REFERENCES temporal_wiki_entries(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_temporal_wiki_prog_scope
          ON temporal_wiki_progressions(project_id, branch_id, entry_id, chapter_order ASC);

        CREATE TABLE IF NOT EXISTS chapter_digest_overlays (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          authority_tier TEXT NOT NULL DEFAULT 'DRAFT',
          chapter_order INTEGER NOT NULL,
          chapter_title TEXT NOT NULL DEFAULT '',
          lifecycle_state TEXT NOT NULL DEFAULT 'WORKING_COMPLETE',
          summary_l0 TEXT NOT NULL DEFAULT '',
          digest_l1 TEXT NOT NULL DEFAULT '',
          cliffhanger TEXT,
          open_loops_json TEXT NOT NULL DEFAULT '[]',
          resolved_loops_json TEXT NOT NULL DEFAULT '[]',
          mentioned_wiki_ids_json TEXT NOT NULL DEFAULT '[]',
          content_hash TEXT NOT NULL DEFAULT '',
          revision_id TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(project_id, branch_id, chapter_id, authority_tier)
        );

        CREATE INDEX IF NOT EXISTS idx_chapter_digest_overlays_order
          ON chapter_digest_overlays(project_id, branch_id, chapter_order ASC);
      `);
    }
  },
  {
    version: 43,
    description: "Wave 7 L01: add dynamic Novel DeepWiki thread pages table",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wiki_thread_pages (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          lens TEXT NOT NULL DEFAULT 'STORY_STATE',
          title TEXT NOT NULL,
          summary_l0 TEXT NOT NULL DEFAULT '',
          focus_prompt TEXT NOT NULL DEFAULT '',
          linked_wiki_ids_json TEXT NOT NULL DEFAULT '[]',
          chapter_range_start INTEGER,
          chapter_range_end INTEGER,
          author_notes TEXT NOT NULL DEFAULT '',
          planned_blueprint_markdown TEXT NOT NULL DEFAULT '',
          compiled_actual_markdown TEXT NOT NULL DEFAULT '',
          mermaid_diagram TEXT,
          citations_json TEXT NOT NULL DEFAULT '[]',
          compiled_source_hash TEXT NOT NULL DEFAULT '',
          origin TEXT NOT NULL DEFAULT 'AUTHOR_CUSTOM',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_wiki_thread_pages_scope
          ON wiki_thread_pages(project_id, branch_id, lens, updated_at DESC);
      `);
    }
  },
  {
    version: 44,
    description: "Wave 8: add structured openLoopIds/statePatches columns and paragraph chunks index for NovelGraph",
    up: (db) => {
      const cols = (db.prepare("PRAGMA table_info(chapter_digest_overlays)").all() as Array<{ name: string }>).map(
        (c) => c.name
      );
      if (!cols.includes("open_loop_items_json")) {
        db.exec("ALTER TABLE chapter_digest_overlays ADD COLUMN open_loop_items_json TEXT NOT NULL DEFAULT '[]';");
      }
      if (!cols.includes("resolved_loop_ids_json")) {
        db.exec("ALTER TABLE chapter_digest_overlays ADD COLUMN resolved_loop_ids_json TEXT NOT NULL DEFAULT '[]';");
      }
      if (!cols.includes("state_patches_json")) {
        db.exec("ALTER TABLE chapter_digest_overlays ADD COLUMN state_patches_json TEXT NOT NULL DEFAULT '[]';");
      }
      if (!cols.includes("manual_state_overrides_json")) {
        db.exec("ALTER TABLE chapter_digest_overlays ADD COLUMN manual_state_overrides_json TEXT NOT NULL DEFAULT '[]';");
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS chapter_paragraph_chunks (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          authority_tier TEXT NOT NULL DEFAULT 'DRAFT',
          chapter_order INTEGER NOT NULL,
          chapter_title TEXT NOT NULL DEFAULT '',
          paragraph_index INTEGER NOT NULL,
          content_hash TEXT NOT NULL DEFAULT '',
          text TEXT NOT NULL,
          entity_ids_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(project_id, branch_id, chapter_id, authority_tier, paragraph_index)
        );

        CREATE INDEX IF NOT EXISTS idx_chapter_paragraph_chunks_scope
          ON chapter_paragraph_chunks(project_id, branch_id, chapter_order ASC, paragraph_index ASC);
      `);
    }
  },
  {
    version: 45,
    description: "Wave 9: add wiki_entity_proposals, open_loop_overrides, and chapter_beat_cards",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS wiki_entity_proposals (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          title TEXT NOT NULL,
          entity_kind TEXT NOT NULL,
          significance TEXT NOT NULL,
          suggested_category TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          evidence_quote TEXT,
          source_chapter_id TEXT NOT NULL,
          source_chapter_order INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'MERGED', 'DISMISSED')),
          merged_into_entry_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_wiki_entity_proposals_scope
          ON wiki_entity_proposals(project_id, branch_id, status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS open_loop_overrides (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          loop_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'RESOLVED', 'SUPERSEDED')),
          resolved_chapter_order INTEGER,
          note TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, loop_id)
        );

        CREATE TABLE IF NOT EXISTS chapter_beat_cards (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          chapter_order INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'LOCKED')),
          core_goal TEXT NOT NULL DEFAULT '',
          beats_json TEXT NOT NULL DEFAULT '[]',
          pov_choice_and_emotion TEXT NOT NULL DEFAULT '',
          must_honor_rules_json TEXT NOT NULL DEFAULT '[]',
          forbidden_spoilers_json TEXT NOT NULL DEFAULT '[]',
          target_loop_ids_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, chapter_id)
        );
      `);
    }
  },
  {
    version: 46,
    description: "Wave 9.5: add effective_chapter_order to open_loop_overrides and card_version to chapter_beat_cards",
    up: (db) => {
      const ovCols = (db.prepare("PRAGMA table_info(open_loop_overrides)").all() as Array<{ name: string }>).map(
        (c) => c.name
      );
      if (!ovCols.includes("effective_chapter_order")) {
        db.exec("ALTER TABLE open_loop_overrides ADD COLUMN effective_chapter_order INTEGER NOT NULL DEFAULT 1;");
      }
      const bcCols = (db.prepare("PRAGMA table_info(chapter_beat_cards)").all() as Array<{ name: string }>).map(
        (c) => c.name
      );
      if (!bcCols.includes("card_version")) {
        db.exec("ALTER TABLE chapter_beat_cards ADD COLUMN card_version INTEGER NOT NULL DEFAULT 1;");
      }
    }
  },
  {
    version: 47,
    description: "Wave 9.5: consolidation leases, proposal evidences, open loop override history & v46 backfill",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chapter_consolidation_leases (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          authority_tier TEXT NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0,
          last_operation_id TEXT,
          last_source_key TEXT,
          last_result_json TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, chapter_id, authority_tier)
        );
      `);

      const propCols = (db.prepare("PRAGMA table_info(wiki_entity_proposals)").all() as Array<{ name: string }>).map(
        (c) => c.name
      );
      if (!propCols.includes("source_draft_version")) {
        db.exec("ALTER TABLE wiki_entity_proposals ADD COLUMN source_draft_version INTEGER;");
      }
      if (!propCols.includes("source_content_hash")) {
        db.exec("ALTER TABLE wiki_entity_proposals ADD COLUMN source_content_hash TEXT;");
      }
      if (!propCols.includes("evidence_status")) {
        db.exec("ALTER TABLE wiki_entity_proposals ADD COLUMN evidence_status TEXT NOT NULL DEFAULT 'VALID';");
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS wiki_proposal_evidences (
          proposal_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          chapter_order INTEGER NOT NULL,
          source_content_hash TEXT NOT NULL DEFAULT '',
          source_draft_version INTEGER NOT NULL DEFAULT 0,
          summary TEXT NOT NULL DEFAULT '',
          evidence_quote TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (proposal_id, chapter_id)
        );

        INSERT OR IGNORE INTO wiki_proposal_evidences (
          proposal_id, project_id, branch_id, chapter_id, chapter_order,
          source_content_hash, source_draft_version, summary, evidence_quote, updated_at
        )
        SELECT
          id, project_id, branch_id, source_chapter_id, source_chapter_order,
          COALESCE(source_content_hash, ''), COALESCE(source_draft_version, 0),
          summary, evidence_quote, updated_at
        FROM wiki_entity_proposals
        WHERE status = 'PENDING';

        UPDATE wiki_entity_proposals
        SET evidence_status = 'UNVERIFIED'
        WHERE status = 'PENDING' AND (source_content_hash IS NULL OR source_content_hash = '');

        -- M3: Repair v45->v46 rows where resolved_chapter_order > 1 got default effective_chapter_order = 1
        UPDATE open_loop_overrides
        SET effective_chapter_order = resolved_chapter_order
        WHERE status IN ('RESOLVED', 'SUPERSEDED')
          AND resolved_chapter_order IS NOT NULL
          AND resolved_chapter_order > 1
          AND effective_chapter_order = 1
          AND updated_at <= COALESCE(
            (SELECT applied_at FROM schema_migrations WHERE version = 46),
            updated_at
          );

        CREATE TABLE IF NOT EXISTS open_loop_override_events (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          loop_id TEXT NOT NULL,
          effective_chapter_order INTEGER NOT NULL,
          seq_in_chapter INTEGER NOT NULL DEFAULT 1,
          authority_tier TEXT NOT NULL DEFAULT 'AUTHOR',
          status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'RESOLVED', 'SUPERSEDED')),
          resolved_chapter_order INTEGER,
          source_content_hash TEXT,
          note TEXT,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_open_loop_override_events_lookup
          ON open_loop_override_events(project_id, branch_id, loop_id, effective_chapter_order ASC, seq_in_chapter ASC);

        INSERT OR IGNORE INTO open_loop_override_events (
          id, project_id, branch_id, loop_id, effective_chapter_order, seq_in_chapter,
          authority_tier, status, resolved_chapter_order, source_content_hash, note, updated_at
        )
        SELECT
          'mig47:' || project_id || ':' || branch_id || ':' || loop_id,
          project_id, branch_id, loop_id,
          COALESCE(effective_chapter_order, resolved_chapter_order, 1),
          1,
          'AUTHOR',
          status,
          resolved_chapter_order,
          NULL,
          note,
          updated_at
        FROM open_loop_overrides;
      `);
    }
  },
  {
    version: 48,
    description: "Wave 9.5 follow-up: chapter_consolidation_operations idempotency table & open_loop_overrides review_status",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chapter_consolidation_operations (
          project_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          chapter_id TEXT NOT NULL,
          authority_tier TEXT NOT NULL,
          operation_id TEXT NOT NULL,
          source_key TEXT NOT NULL,
          request_seq INTEGER NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, branch_id, chapter_id, authority_tier, operation_id)
        );
      `);

      const ovCols = (db.prepare("PRAGMA table_info(open_loop_overrides)").all() as Array<{ name: string }>).map(
        (c) => c.name
      );
      if (!ovCols.includes("review_status")) {
        db.exec("ALTER TABLE open_loop_overrides ADD COLUMN review_status TEXT NOT NULL DEFAULT 'CONFIRMED';");
      }

      db.exec(`
        UPDATE open_loop_overrides
        SET review_status = 'NEEDS_REVIEW'
        WHERE status IN ('RESOLVED', 'SUPERSEDED')
          AND resolved_chapter_order IS NOT NULL
          AND resolved_chapter_order > 1
          AND effective_chapter_order = resolved_chapter_order
          AND updated_at > COALESCE((SELECT applied_at FROM schema_migrations WHERE version = 46), 0)
          AND EXISTS (
            SELECT 1 FROM open_loop_override_events e
            WHERE e.id = 'mig47:' || open_loop_overrides.project_id || ':' || open_loop_overrides.branch_id || ':' || open_loop_overrides.loop_id
          );
      `);
    }
  },
  {
    version: 49,
    description: "Wave 9.5 final remediation: progression/digest provenance, operation status/receipt v2, proposal evidence_id & override event review_status",
    up: (db) => {
      const hasTable = (table: string) =>
        Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
      const hasCol = (table: string, col: string) =>
        hasTable(table) &&
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === col);

      if (hasTable("temporal_wiki_progressions")) {
        if (!hasCol("temporal_wiki_progressions", "origin")) {
          db.exec("ALTER TABLE temporal_wiki_progressions ADD COLUMN origin TEXT NOT NULL DEFAULT 'AUTHOR';");
        }
        if (!hasCol("temporal_wiki_progressions", "provenance_status")) {
          db.exec("ALTER TABLE temporal_wiki_progressions ADD COLUMN provenance_status TEXT NOT NULL DEFAULT 'VERIFIED';");
        }
        db.exec(`
          UPDATE temporal_wiki_progressions
          SET origin = 'LEGACY_UNKNOWN', provenance_status = 'UNVERIFIED_LEGACY'
          WHERE authority_tier = 'CANON'
            AND (
              source_hash IS NULL OR source_hash = '' OR
              evidence_quote IS NULL OR evidence_quote = ''
            );
        `);
      }

      if (hasTable("chapter_digest_overlays")) {
        if (!hasCol("chapter_digest_overlays", "provenance_status")) {
          db.exec("ALTER TABLE chapter_digest_overlays ADD COLUMN provenance_status TEXT NOT NULL DEFAULT 'VERIFIED';");
        }
        db.exec(`
          UPDATE chapter_digest_overlays
          SET provenance_status = 'UNVERIFIED_LEGACY'
          WHERE authority_tier = 'CANON'
            AND (
              revision_id IS NULL OR revision_id = '' OR
              content_hash IS NULL OR content_hash = '' OR
              NOT EXISTS (
                SELECT 1 FROM accepted_source_heads h
                JOIN source_revisions sr ON sr.id = h.source_revision_id
                WHERE h.project_id = chapter_digest_overlays.project_id
                  AND h.branch_id = chapter_digest_overlays.branch_id
                  AND h.chapter_id = chapter_digest_overlays.chapter_id
                  AND sr.id = chapter_digest_overlays.revision_id
                  AND sr.content_hash = chapter_digest_overlays.content_hash
              )
            );
        `);
      }

      if (hasTable("chapter_consolidation_operations")) {
        if (!hasCol("chapter_consolidation_operations", "status")) {
          db.exec("ALTER TABLE chapter_consolidation_operations ADD COLUMN status TEXT NOT NULL DEFAULT 'COMPLETED';");
        }
        if (!hasCol("chapter_consolidation_operations", "receipt_version")) {
          db.exec("ALTER TABLE chapter_consolidation_operations ADD COLUMN receipt_version INTEGER NOT NULL DEFAULT 1;");
        }
      }

      if (hasTable("wiki_proposal_evidences")) {
        if (!hasCol("wiki_proposal_evidences", "evidence_id")) {
          db.exec("ALTER TABLE wiki_proposal_evidences ADD COLUMN evidence_id TEXT NOT NULL DEFAULT '';");
        }
        db.exec(`
          UPDATE wiki_proposal_evidences
          SET evidence_id = 'wpev-mig49:' || proposal_id || ':' || chapter_id || ':' || updated_at
          WHERE evidence_id = '' OR evidence_id IS NULL;
        `);
      }

      if (hasTable("open_loop_override_events")) {
        if (!hasCol("open_loop_override_events", "review_status")) {
          db.exec("ALTER TABLE open_loop_override_events ADD COLUMN review_status TEXT NOT NULL DEFAULT 'CONFIRMED';");
        }
        db.exec(`
          UPDATE open_loop_override_events
          SET review_status = 'NEEDS_REVIEW'
          WHERE id LIKE 'mig47:%'
            AND EXISTS (
              SELECT 1 FROM open_loop_overrides o
              WHERE o.project_id = open_loop_override_events.project_id
                AND o.branch_id = open_loop_override_events.branch_id
                AND o.loop_id = open_loop_override_events.loop_id
                AND o.review_status = 'NEEDS_REVIEW'
            );
        `);
      }
    }
  }
];


function getMigrationState(db: DatabaseSync, latestVersion: number): { appliedCount: number; maxVersion: number } {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS applied_count, COALESCE(MAX(version), 0) AS max_version FROM schema_migrations WHERE version <= ?"
    )
    .get(latestVersion) as { applied_count?: number; max_version?: number } | undefined;
  return {
    appliedCount: Number(row?.applied_count ?? 0),
    maxVersion: Number(row?.max_version ?? 0)
  };
}

export function migrateDatabase(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -65536;
    PRAGMA temp_store = MEMORY;
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL,
      description TEXT NOT NULL
    );
  `);

  const latestVersion = migrations[migrations.length - 1]?.version ?? 0;
  const state = getMigrationState(db, latestVersion);
  if (state.appliedCount >= migrations.length && state.maxVersion >= latestVersion) {
    return;
  }

  for (const migration of migrations) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const applied = db
        .prepare("SELECT 1 FROM schema_migrations WHERE version = ?")
        .get(migration.version);
      if (!applied) {
        migration.up(db);
        db.prepare("INSERT INTO schema_migrations(version, applied_at, description) VALUES (?, ?, ?)")
          .run(migration.version, Date.now(), migration.description);
      }
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* preserve the migration error */ }
      throw error;
    }
  }
}

export function getMigrationHistory(db: DatabaseSync): Array<{ version: number; appliedAt: number; description: string }> {
  return (db.prepare("SELECT version, applied_at, description FROM schema_migrations ORDER BY version").all() as Array<{
    version: number;
    applied_at: number;
    description: string;
  }>).map((row) => ({ version: Number(row.version), appliedAt: Number(row.applied_at), description: row.description }));
}
