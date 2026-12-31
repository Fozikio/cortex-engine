# cortex-engine

Portable cognitive engine for AI agents. Published as `@fozikio/cortex-engine` on npm.

## Workflow tier: Production

Conventional commits with scopes and explanatory bodies, PR-required (no direct
pushes to master), the `local-ci` status (`npm run ci:local -- <branch>` on the PR's
final head) as the merge gate required by the master ruleset, Keep-a-Changelog CHANGELOG.md with
semver tags. New clones: run `git config core.hooksPath .githooks` once to
activate the commit-msg lint hook.

## Commands

```bash
npm run build        # tsc → dist/
npm run dev          # tsc --watch
npm run test         # vitest (requires --experimental-vm-modules)
npm run test:watch   # vitest watch mode
npm run serve        # Start MCP server (node dist/bin/serve.js)
npm run docs:tools   # Regenerate docs/tools-reference.md from dist/ (build first)
npm run ci:local -- <ref>  # Merge gate: CI checks in a clean worktree, posts `local-ci` status
```

## Architecture

```
src/
├── bin/            # CLI entry points (serve.js, cortex-engine CLI)
├── bridges/        # Cross-namespace bridging
├── cli/            # CLI command tree, arg parsing, TUI
├── core/           # Config, types, utilities
├── engines/        # Cognitive processing, memory consolidation, FSRS, dream pipeline
├── federation/     # Peer discovery via sigil, cross-instance queries
├── mcp/            # MCP server; 60 tools, `DEFAULT_COGNITIVE_TOOLS` (core/config.ts) on by default
├── namespace/      # Multi-namespace management
├── plugins/        # Plugin system
├── providers/      # LLM/embedding providers (Anthropic, OpenAI, Vertex, HuggingFace)
├── rest/           # REST API server
├── services/       # Local daemon supervisor, probe, watchdog
├── stores/         # Storage backends
│   ├── sqlite.ts   # Local SQLite (better-sqlite3)
│   └── firestore.ts # Cloud Firestore
├── tools/          # Tool definitions
├── triggers/       # Event triggers
└── index.ts        # Main entry + re-exports
```

Root dirs outside `src/`: `reflex-rules/` (reflex YAML rules), `skills/` (Claude Code skills), `hooks/` (shell hooks), `openclaw-plugin/` (OpenClaw integration), `examples/` (example CLAUDE.md, session flow).

## Docs

- `docs/tools-reference.md` — generated MCP tool reference (`npm run docs:tools`)
- `docs/storage-backends.md` — SQLite vs Firestore backend contract
- `docs/concurrency.md` — transaction and locking rules (see below)

## Key Exports

- `.` — Core engine, types, tools
- `./stores/sqlite` — SQLite storage backend
- `./stores/firestore` — Firestore storage backend
- `./mcp` — MCP server
- `./rest` — REST API

## Critical Rules

- ESM only (`"type": "module"`) — all imports need `.js` extensions
- Target: ES2022, Module: NodeNext
- Strict TypeScript — `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`
- LLM/embedding providers are peer dependencies (optional) — don't add them as direct deps
- SQLite via `better-sqlite3` (native addon) — needs rebuild on Node version changes

## Concurrency invariants

- One cortex-engine process per SQLite database. Cross-process locking is not provided.
- Multi-step writes (memory + edges, belief + memory update, etc.) MUST use `store.withTransaction(async (txn) => { ... })`. Single writes do not need wrapping.
- Inside the `withTransaction` closure: store ops only. No LLM calls, no embeds, no network. Fetch external data before the transaction and pass it in.
- SQLite serializes transactions through a Promise-chained mutex per store instance; `busy_timeout = 5000` covers checkpoint contention.
- See `docs/concurrency.md` for the full contract, Firestore parity notes, and call-site rationale.
