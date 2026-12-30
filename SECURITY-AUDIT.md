# ORBIT Security Audit & Remediation Report

> Conducted using the **Cloudflare `security-audit` skill** methodology across three parallel trust-boundary tracks:
> 1. **Server, API, WebSocket, Crypto & Data Isolation** (`server/**`)
> 2. **Client-Side XSS, CRDT Sync & Nebula AI Prompt/Output** (`src/**`, `index.html`)
> 3. **Docker, AWS Deployment, Supply Chain & Rust/WASM** (`Dockerfile`, `docker-compose.yml`, `deploy/**`, `vite.config.ts`, `crates/orbit-sim/src/lib.rs`)

---

## Summary of Findings & Remediation Status

| ID | Severity | Area | Finding | Status |
| :--- | :--- | :--- | :--- | :--- |
| `ORBIT-SEC-01` | **High** | WebSocket / Auth | Captain authority bypass via duplicate `peerId` spoofing and unconditional `!room.captainPeerId` fallback | **Fixed** (`server/index.mjs`) |
| `ORBIT-SEC-02` | **High** | REST API / Postgres | Unauthenticated planet delete/checkpoint when `existingHash` is null; Postgres fallback wiped `hostSecretHash` on `planet.publish` | **Fixed** (`server/index.mjs`, `server/services/postgres.mjs`) |
| `ORBIT-SEC-03` | **High** | Rate Limit / DoS | Untrusted leftmost `X-Forwarded-For` bypassed rate limits & allowed targeted IP lockout via leaked `ipWsCounts` before `ws.on("close")` | **Fixed** (`server/index.mjs`, `server/gemini-handler.mjs`) |
| `ORBIT-SEC-04` | **High** | Cryptography | Hardcoded AES-256-GCM fallback key in production and key conflation with `ORBIT_DIAGNOSTICS_TOKEN` | **Fixed** (`server/services/s3.mjs`) |
| `ORBIT-SEC-05` | **High** | WebSocket DoS | Malformed Yjs frames broke compaction and `yjs-sync-req` allowed bandwidth amplification | **Fixed** (`server/index.mjs`) |
| `F-02` | **High** | Client / Auth | `hostSecret` transmitted in WebSocket URL query string (`?hostToken=...`) | **Fixed** (`src/workspace/sync-client.ts`, `server/index.mjs`) |
| `F-03` | **High** | Client / XSS | Unsanitized HTML in `.html` export and print iframe; unsafe URL schemes in links/images | **Fixed** (`src/workspace/html-sanitize.ts`, `src/workspace/export-import.ts`, `src/workspace/DocPanel.tsx`) |
| `F-04` | **High** | Nebula AI | Cross-peer untrusted workspace data injected into AI context without untrusted-data boundary framing | **Hardened** (`src/workspace/room-context.ts`) |
| `INFRA-01` | **High** | AWS / Caddy | Missing CloudFront origin verification header (`X-Origin-Verify`) on Caddy origin | **Fixed** (`deploy/Caddyfile`, `docker-compose.yml`) |
| `ORBIT-SEC-06` | **Medium** | Data Isolation | `GET /api/planets/:slug` disclosed `private`/`archived` metadata without `X-Orbit-Host-Secret` | **Fixed** (`server/index.mjs`) |
| `ORBIT-SEC-07` | **Medium** | HTTP / WS Parsing | Malformed `Host` header threw outside `try/catch` in HTTP & WS `upgrade` | **Fixed** (`server/index.mjs`) |
| `ORBIT-SEC-08` | **Medium** | WebSocket CSWSH | Missing `Origin` header validation on WebSocket upgrade | **Fixed** (`server/index.mjs`) |
| `F-05` | **Medium** | Cryptography | `Math.random()` used for `hostSecret` and low-entropy 6-char `inviteToken` | **Fixed** (`src/planet-store.ts`) |
| `F-06` | **Medium** | Observability | Incomplete secret redaction for `hostToken`/`invite` query params and nested `context` in client diagnostics | **Fixed** (`src/observability.ts`) |
| `INFRA-03` | **Medium** | Docker Compose | Fail-open default fallback passwords (`orbit_change_me`) if `.env` omitted variables | **Fixed** (`docker-compose.yml`) |
| `INFRA-04` | **Medium** | Docker Compose | Plaintext `REDIS_PASSWORD` interpolated into container `command` / `healthcheck` metadata | **Fixed** (`docker-compose.yml`) |
| `INFRA-05` | **Low** | Container Hardening | Runtime `node` user owned `dist/` and `server/`; missing `read_only`, `cap_drop: ALL`, `no-new-privileges` | **Fixed** (`Dockerfile`, `docker-compose.yml`) |
| `ORBIT-SEC-09` | **Low** | Observability | Unscrubbed `err.message` returned in HTTP 500 `rootCause` in production | **Fixed** (`server/observability.mjs`) |
| `F-07` | **Low** | Client Input | Missing size/type validation in `.orbit` snapshot import & unescaped `commentId` in `querySelector` | **Fixed** (`src/workspace/export-import.ts`, `src/workspace/DocPanel.tsx`) |
| `SC-03` | **Low** | Git Hygiene | `.gitignore` missing `*.log`, `*.env`, `*.p12`, `*.pfx`, `*.jks`, `.aws/` | **Fixed** (`.gitignore`) |

---

## Key Architectural Security Properties Verified
- **Zero Inline Scripts & Strict CSP:** Theme initialization moved to `public/theme-init.js`; `Content-Security-Policy` enforces `script-src 'self' 'wasm-unsafe-eval'`, `object-src 'none'`, `frame-ancestors 'none'`.
- **Zero Secrets in Client Bundle:** Gemini API key, S3 encryption key, Postgres/Redis/RabbitMQ credentials, and `ORBIT_DIAGNOSTICS_TOKEN` remain strictly server-side.
- **Rust/WASM Memory Bounds:** All FFI entry points (`sim_add_ui_rect`, `sim_set_formation`, `sim_pulse_at_screen`, `sim_step`) clamp indices and counts safely against fixed buffers.
- **Defense-in-Depth on AWS:** Postgres, Redis, and RabbitMQ run exclusively on the private `orbit_internal` Docker bridge network with zero public ports; only Caddy (`80`/`443`) faces CloudFront with `X-Origin-Verify`.
