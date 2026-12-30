# ORBIT — A Place to Think Together

**ORBIT** is a local-first, real-time collaborative workspace where teams spin up zero-friction rooms ("Planets") combining a collaborative document editor, infinite spatial whiteboard, encrypted WebRTC voice, synchronized Audius background music, and **Nebula** (a context-aware streaming AI assistant that writes, summarizes, and draws editable diagrams directly on the whiteboard).

## Architecture Highlights

- **3D Interactive Landing:** Custom **Rust -> WebAssembly** (`21,000` particles, `O(N)` radix sort, zero Cargo dependencies, `126.6 kB` binary) + **WebGL 2.0** instanced shader.
- **Local-First CRDT Sync:** **Yjs** + **IndexedDB** + **WebSockets (`/ws`)** + **BroadcastChannel** for instant `0 ms` local edits, offline resilience, and conflict-free multi-peer convergence.
- **Full Distributed Backend (`server/`):**
  - **PostgreSQL** (`server/services/postgres.mjs`) — Users, saved Planet metadata, Explore full-text `tsvector` + GIN search, snapshots, and AI usage ledger.
  - **Redis** (`server/services/redis.mjs`) — Cross-pod WebSocket Pub/Sub fan-out, live `"N orbiting"` presence counters, and sliding-window rate limiting.
  - **RabbitMQ** (`server/services/rabbitmq.mjs` + `server/worker.mjs`) — Durable topic exchange (`orbit.events`) + Dead-Letter Queues for async Yjs snapshot compaction, Explore indexing, and AI metering.
  - **SQLite WAL** (`server/services/sqlite-wal.mjs`) — Built-in Node 22 `node:sqlite` Write-Ahead Log on relay nodes for sub-millisecond crash safety on active rooms.
  - **AWS S3** (`server/services/s3.mjs`) — AES-256-GCM authenticated encryption (with AAD binding) for `.orbit` snapshots & exports.
- **AI-Native Observability:** Structured `OrbitDiagnosticError` payloads (`traceId`, `code`, `subsystem`, `sourceFile`, `rootCause`, `remediation[]`), `/api/health`, token-gated `/api/diagnostics`, React `WorkspaceErrorBoundary`, and `window.__ORBIT_DIAGNOSTICS__`.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for full system design diagrams and capacity math, and [SECURITY-AUDIT.md](./SECURITY-AUDIT.md) for security review & remediation details.

## Quick Start

### Local Development (Zero External Services Required)
All cloud services gracefully fall back to local memory/disk/SQLite WAL when env vars are unset:

```bash
npm install
npx vite build
npm start
# Open http://127.0.0.1:8080
```

### Full Stack with Docker Compose (Orbit + Postgres + Redis + RabbitMQ + SQLite WAL + Caddy)
```bash
cp .env.example .env
# Edit .env with your GEMINI_API_KEY and strong passwords
docker compose up -d --build
```

### Run Automated Evaluation Suite
```bash
npm run eval
```
