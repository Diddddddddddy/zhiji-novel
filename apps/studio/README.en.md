# Narrative OS Studio

Narrative OS Studio is the authoring workspace for Narrative OS. Studio owns interaction and editing experience; the local Runtime and Narrative Kernel own project, design, plan, manuscript revision, review, and Canon authority.

## Product path

```text
Narrative Studio → Runtime → Pi Agent → Narrative Kernel → SQLite Authority / Derived Graph
```

Studio does not access the Narrative Authority database or a model provider directly. A Working Draft may be cached locally, while Accepted Source, Design, Plan, and Canon enter the Kernel only through the Runtime domain contract.

## Development

```bash
pnpm install
pnpm --filter @narrative-os/studio-app dev
pnpm --filter @narrative-os/studio-app typecheck
pnpm --filter @narrative-os/studio-app build
```

Desktop development requires Rust: `pnpm --filter @narrative-os/studio-app dev:desktop`. The current build has no online updater; release signing, Runtime sidecar, and production CSP are completed as release engineering work.

## Data and security

- The Runtime exposes only a local session-protected service boundary.
- Model credentials are managed by Runtime secure storage and must never enter browser storage, Narrative SQLite, logs, or frontend persistence.
- Graph, FTS, and Context Cache are rebuildable Derived State, not sources of truth.

## Provenance and license

Studio adapts editor and interaction assets from Easy-writing. Attribution is retained in `third_party/provenance/` and `references/easy-writing`; that provenance does not make the upstream project a product runtime or release endpoint.

This directory is licensed under [AGPL-3.0](./LICENSE).
