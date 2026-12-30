# ORBIT — System Design & Production Scalability Architecture

> [!NOTE]
> **Positioning:** ORBIT is a **local-first, real-time collaborative workspace** combining a rich collaborative document editor, infinite spatial whiteboard, encrypted room voice, synced background audio, and a context-aware AI assistant (**Nebula**) inside zero-friction ephemeral or persistent rooms ("Planets").
>
> **Infrastructure Target:** Designed for **100,000 DAU / 15,000 peak concurrent users** on the **AWS ecosystem**, combining **Redis**, **RabbitMQ**, **PostgreSQL**, and **SQLite** — with every technology assigned a clear, non-redundant architectural role.

---

## 1. Design Goals & Hypothetical Scale Targets

| Dimension | Target Metric | Engineering Implication |
| :--- | :--- | :--- |
| **Active Users** | **100,000 DAU** / **15,000 peak concurrent users** | CloudFront edge frontends + horizontally scaled ECS Fargate WebSocket & API clusters |
| **Concurrent Rooms ("Planets")** | **3,000–5,000 active rooms** at peak (avg 3–5 peers/room, max 50) | Sticky room routing via ALB + Redis Pub/Sub cross-node fan-out |
| **Local Interaction Latency** | **< 16 ms** (60 FPS) for typing, drawing, and 3D particle physics | Local-first Yjs CRDT + SQLite/IndexedDB + Rust/WASM (`21,000` agents) + WebGL2 |
| **CRDT Sync Propagation** | **p95 < 120 ms** intra-region, **p99 < 250 ms** cross-region | Binary delta framing over WSS + Redis Pub/Sub + regional relay nodes |
| **Voice Audio Latency** | **< 150 ms** mouth-to-ear | P2P WebRTC Mesh (`<= 6` peers), automatic LiveKit SFU + Coturn upgrade (`7–50`) |
| **AI Time-to-First-Token (TTFT)** | **p95 < 800 ms** (streaming SSE) | Context window budgeting, FNV-1a delta hashing, tiered Gemini model routing |
| **Availability & Data Loss** | **99.95% uptime**, **0% local work loss** on disconnect | Offline-first local persistence + conflict-free Yjs merge on reconnect |

---

## 2. High-Level AWS System Architecture

```mermaid
flowchart TB
    subgraph Client["Browser Client (Local-First Runtime)"]
        UI["React 18 + TypeScript + Tailwind"]
        Landing["Rust/WASM (21k Agents) + WebGL2"]
        CRDT["Yjs CRDT Engine"]
        LocalDB["SQLite WASM (OPFS) / IndexedDB"]
        Editors["TipTap Doc · Excalidraw Board · Chat"]
        Media["WebRTC Voice + Audius Synced Audio"]
        UI --> Editors
        Editors <--> CRDT
        CRDT <--> LocalDB
        UI --> Media
        UI --> Landing
    end

    subgraph Edge["AWS Edge & Ingress"]
        R53["Amazon Route 53 (Latency DNS)"]
        CF["Amazon CloudFront (CDN)"]
        WAF["AWS WAF + TLS 1.3 (ACM)"]
        ALB["Application Load Balancer (Sticky WSS + HTTPS)"]
        R53 --> CF
        R53 --> WAF --> ALB
    end

    subgraph Compute["AWS Compute Tier (Amazon ECS Fargate / EKS)"]
        WS["Realtime Relay Fleet (Node/TS WebSockets + Local SQLite WAL)"]
        API["Core API & Nebula AI Proxy (SSE Streaming)"]
        Workers["Async Worker Fleet (Compaction · Exports · Moderation)"]
        SFU["Media Cluster on EC2 (LiveKit SFU + Coturn TURN)"]
    end

    subgraph Messaging["In-Memory & Async Messaging"]
        Redis["Amazon ElastiCache for Redis (Pub/Sub · Presence · Rate Limits)"]
        RMQ["Amazon MQ for RabbitMQ (Durable Work Queues · DLQ)"]
    end

    subgraph Data["AWS Data & Storage Tier"]
        PG["Amazon RDS / Aurora PostgreSQL (Users · Planets · Explore Search)"]
        S3["Amazon S3 (Static Bundle · WASM · Encrypted .orbit Snapshots)"]
        SM["AWS Secrets Manager (Gemini Keys · OAuth · Signing Keys)"]
    end

    subgraph External["External Services"]
        LLM["Google Gemini API (Nebula AI)"]
        Audius["Audius Decentralized API v1"]
    end

    Client -->|"Static HTML/JS/WASM"| CF --> S3
    Client <-->|"WSS Binary Yjs Deltas + Signaling"| ALB --> WS
    Client -->|"HTTPS REST + SSE /api/gemini/stream"| ALB --> API
    Client <-->|"DTLS-SRTP Audio"| SFU
    Client -->|"Direct Audio Stream"| Audius

    WS <-->|"Cross-Pod Room Fan-Out + Live Counts"| Redis
    WS -->|"room.idle / planet.save / export.req"| RMQ
    API -->|"Quota & Rate-Limit Checks"| Redis
    API -->|"AI Metering & Audit Events"| RMQ
    API -->|"Streaming Inference"| LLM
    API -.->|"Key Retrieval"| SM

    RMQ -->|"Consume Async Jobs"| Workers
    Workers -->|"Write Encrypted Snapshots & Exports"| S3
    Workers -->|"Update Metadata & Search Index"| PG
    API <-->|"Auth · Saved Planets · Explore Queries"| PG
```

---

## 3. Why Every Technology in the Stack Earns Its Place

### Client & Real-Time Application Stack (Built Today)
| Layer | Technology | Why It Was Chosen |
| :--- | :--- | :--- |
| **3D Graphics & Physics** | **Rust -> WebAssembly (`wasm32-unknown-unknown`) + WebGL2** | Simulates `21,000` particles at 60 FPS using `O(N)` 16-bit depth radix sort and zero-copy linear-memory uploads (`126.6 kB` WASM, zero Cargo deps). |
| **Frontend Shell** | **Vanilla TS (Landing) + Lazy-Loaded React 18 + Vite + Tailwind CSS** | Keeps initial landing bundle lean (`~79 kB` HTML, `~79 kB` JS) while code-splitting heavy editors (`TipTap`, `Excalidraw`, `PDF.js`, `KaTeX`) on demand. |
| **Conflict-Free Sync** | **Yjs CRDT + `BroadcastChannel` + Binary WebSocket** | Zero server lock contention; mathematically merges concurrent edits across Doc, Board, Chat, Permissions, and Music. |
| **Local Storage** | **SQLite WASM (OPFS) / IndexedDB (`y-indexeddb`)** | Gives instant `0 ms` local reads/writes, full offline editing, and fast local full-text search across cached Planets without hitting the network. |
| **Voice & Music** | **WebRTC (DTLS-SRTP) + Audius API v1** | Encrypted room voice with VAD auto-ducking (`48%` gain reduction) and zero-login decentralized audio streaming (`±0.75s` drift correction). |
| **AI Assistant (Nebula)** | **Google GenAI SDK (`@google/genai`) + SSE Streaming Proxy** | Server-side key isolation, streaming reasoning traces (`thought`) + answers (`delta`), and low-token graph compilation for the whiteboard. |

### Production Backend & AWS Infrastructure Stack (100k DAU Scale)
| Component | AWS / Backend Service | Specific Responsibility (No Overlap) |
| :--- | :--- | :--- |
| **CDN & Object Store** | **Amazon CloudFront + Amazon S3** | Serves static assets + `orbit_sim.wasm` from edge PoPs; stores encrypted `.orbit` Yjs snapshots, published thumbnails, and generated `.pdf`/`.docx`/`.zip` exports. |
| **Compute & Routing** | **Route 53 + AWS WAF + ALB + ECS Fargate** | Latency-based DNS, DDoS/bot protection, sticky WebSocket routing for relay pods, and independent horizontal autoscaling for the REST/Nebula AI proxy and background workers. |
| **In-Memory Backbone** | **Amazon ElastiCache for Redis** | **(1)** Pub/Sub fan-out so peers in the same Planet connected to different ECS relay pods stay in sync; **(2)** Ephemeral live presence & `"N orbiting"` Explore counters with TTLs; **(3)** Sliding-window rate limiting for Nebula AI & room joins. |
| **Async Message Broker** | **Amazon MQ for RabbitMQ** | Decouples slow, failure-prone jobs from the `< 120 ms` WebSocket hot path using durable queues, exchanges, retries, and Dead-Letter Queues (DLQs): snapshot compaction, S3 archival, heavy exports, Explore thumbnail/indexing, and AI usage metering. |
| **Relational Database** | **Amazon RDS / Aurora PostgreSQL** | Source of truth for strongly consistent relational data: users, OAuth links (Google/GitHub/X), persistent Planet metadata, Captain/Crew RBAC, Explore full-text search (`tsvector` + GIN indexes), and S3 snapshot pointers. |
| **Embedded Crash-Safe WAL** | **SQLite (Client OPFS + Relay Local WAL)** | On the client: structured offline search & local workspace cache. On stateful relay pods: zero-latency local Write-Ahead Log (`WAL` mode) for active persistent rooms so a pod crash never loses un-archived Yjs deltas before RabbitMQ flushes them to S3. |
| **Voice Media Tier** | **Amazon EC2 (LiveKit SFU + Coturn TURN)** | Dedicated compute-optimized EC2 nodes with Elastic IPs for UDP media forwarding when rooms grow past 6 peers and TURN relay fallback for strict NATs. |
| **Security & Observability** | **AWS Secrets Manager + Amazon CloudWatch** | Rotates Gemini API keys and JWT signing secrets; tracks WebSocket saturation, RabbitMQ queue depth, Redis hit ratio, RDS latency, and AI token burn. |

---

## 4. Deep Dive into Key Subsystems

### 4.1 Real-Time Sync Flow: WebSocket Relay + Redis Pub/Sub + SQLite WAL
- **Current Implementation:** Single-node RAM-only WebSocket relay (`server/relay.mjs`) with a bounded ring buffer (`MAX_ROOM_UPDATES = 400`) and a `15-minute` empty-room auto-purge (`GRACE_MS = 900,000 ms`).
- **Production Scale-Out (Multi-Pod on ECS + Redis):**
  1. **ALB** routes WebSocket connections using sticky routing / `planetSlug` affinity so most peers in a room land on the same relay pod.
  2. When peers in the same Planet land on *different* ECS pods (e.g., during autoscaling or multi-AZ failover), pods publish binary Yjs deltas to **Redis Pub/Sub** channel `planet:<slug>:deltas`.
  3. **Ephemereal Private Planets** stay strictly in RAM + Redis Pub/Sub and auto-expire `15 minutes` after the last peer leaves (zero Postgres/S3 footprint).
  4. **Persistent Saved Planets** append deltas to a local **SQLite WAL** on the relay pod (sub-millisecond durability) and publish a `planet.checkpoint` event to **RabbitMQ** every 60s or on room idle.

```mermaid
sequenceDiagram
    participant A as Peer A (Browser + SQLite/IDB)
    participant P1 as ECS Relay Pod 1 (SQLite WAL)
    participant RD as ElastiCache Redis (Pub/Sub)
    participant P2 as ECS Relay Pod 2
    participant B as Peer B (Browser)
    participant MQ as RabbitMQ (Amazon MQ)
    participant W as Archival Worker -> S3 & RDS

    A->>A: Commit edit locally (0 ms)
    A->>P1: Binary Yjs delta (WSS)
    P1->>P1: Append to RAM + SQLite WAL (if Saved)
    P1->>RD: PUBLISH planet:{slug}
    RD->>P2: Forward delta (< 5 ms)
    P2->>B: Broadcast delta (WSS)
    B->>B: Conflict-free Yjs merge
    P1-->>MQ: Emit planet.checkpoint (every 60s / on idle)
    MQ-->>W: Compact Yjs -> Encrypt -> S3 + Update RDS
```

---

### 4.2 Async Job Architecture with RabbitMQ
Using **RabbitMQ** (via Amazon MQ) keeps the real-time collaboration path fast and resilient by isolating heavy workloads into dedicated topic exchanges and queues:

| Routing Key | Queue | Consumer Worker | Failure Handling |
| :--- | :--- | :--- | :--- |
| `planet.checkpoint` | `q.snapshot.compact` | Merges Yjs deltas into a single binary snapshot, encrypts with KMS key, uploads to **S3**, updates `planets.latest_snapshot_key` in **PostgreSQL** | 3x exponential retry -> DLQ + CloudWatch alarm |
| `planet.publish` | `q.explore.index` | Strips private chat, extracts Doc/Board preview text, updates PostgreSQL `tsvector` search index, warms CloudFront cache | Idempotent upsert by `(planet_id, version)` |
| `export.request` | `q.export.render` | Generates heavy multi-page `.pdf` / `.docx` / `.zip` archives off-thread, stores in S3 with 15-min presigned URL | Auto-cleanup lifecycle rule on S3 bucket |
| `nebula.usage` | `q.ai.metering` | Records per-user/room Gemini token consumption, updates quota ledgers in PostgreSQL without slowing SSE responses | Batched inserts every 2s |

---

### 4.3 Core PostgreSQL Schema (Amazon RDS / Aurora)
Only **persistent** and **published** data touches PostgreSQL; ephemeral rooms never create database rows.

```sql
-- Core relational tables (simplified)
users (id UUID PK, email UNIQUE, display_name, avatar_url, auth_provider, created_at)

planets (
  id UUID PK,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  owner_id UUID REFERENCES users(id),
  visibility TEXT CHECK (visibility IN ('private', 'unlisted', 'public')),
  is_persistent BOOLEAN DEFAULT FALSE,
  latest_s3_snapshot_key TEXT,
  search_vector TSVECTOR,        -- GIN indexed for Explore search
  updated_at TIMESTAMPTZ
)

planet_members (
  planet_id UUID REFERENCES planets(id),
  user_id UUID REFERENCES users(id),
  role TEXT CHECK (role IN ('captain', 'editor', 'viewer')),
  PRIMARY KEY (planet_id, user_id)
)

planet_snapshots (
  id UUID PK,
  planet_id UUID REFERENCES planets(id),
  version INT NOT NULL,
  s3_key TEXT NOT NULL,
  byte_size INT NOT NULL,
  created_at TIMESTAMPTZ
)
```

---

### 4.4 Voice Scaling: Hybrid P2P Mesh -> LiveKit SFU
- **Small Rooms (`2–6` peers, ~85% of sessions):** Full-mesh **WebRTC P2P** with STUN/TURN. Zero media server bandwidth cost; lowest possible latency.
- **Larger Rooms (`7–50` peers):** Seamless handoff to **LiveKit SFU** running on AWS EC2 compute-optimized instances with **Coturn** TURN fallback for corporate/symmetric NATs.
  - Reduces client uplink from `N - 1` streams to **`1` uplink stream** regardless of room size.
  - Captain mute/kick/view-only controls are enforced server-side on the SFU and relay.

---

### 4.5 Nebula AI Pipeline & Token Economics
1. **Bounded Multi-Surface Context Packet (`room-context.ts`):**
   - **Document:** Head/tail windowed to `3,200 chars` + up to `6` unresolved comments.
   - **Spatial Board:** Semantic graph digest (`1,200 chars` max — labeled nodes + bound edges + annotations) instead of raw Excalidraw JSON (**~90–95% token reduction**).
   - **Chat & Memory:** Last `14` messages (`320 chars` each) + rolling `20`-entry room activity log + FNV-1a change hashing.
2. **Low-Token Spatial Board Drawing (`board-ai.ts`):**
   - Hybrid DSL: Nebula emits compact topological graph JSON (`~150–500` tokens); the browser runs deterministic `LR`/`TB`/`RADIAL` layout and perimeter ray-clipped arrow binding.
3. **Gateway Guardrails:**
   - **Redis** sliding-window rate limiter per user & room + `2 MB` payload guard + SSE abort propagation + async token accounting via **RabbitMQ**.

---

## 5. Back-of-the-Envelope Capacity Estimation (100k DAU)

- **WebSocket Fleet (ECS Fargate):** `15,000` peak concurrent users across `~4,000` active rooms.
  - `~50 KB` RAM per socket + `~250 KB` compacted CRDT state per room -> **`~1.75 GB` total active RAM** -> comfortably served by **4–6 ECS Fargate tasks** (`2 vCPU / 4 GB RAM` each) across 2 Availability Zones for headroom and zero-downtime deploys.
- **Redis (ElastiCache):** `4,000` active Pub/Sub channels + presence keys + rate-limit counters -> **`< 500 MB` RAM** (`cache.r7g.large` primary + replica).
- **RabbitMQ (Amazon MQ):** ~`50–150 msg/sec` peak across checkpoints, exports, and AI metering -> single active/standby broker pair (`mq.m5.large`) with < 5% CPU utilization.
- **PostgreSQL (Aurora):** ~`200–400 QPS` peak (Explore search, auth, saved planet loads) -> `db.r6g.large` writer + 1 read replica for Explore browsing.
- **S3 Storage:** Assuming `50,000` saved Planets averaging `300 KB` compressed snapshots + 10 versions -> **`~150 GB`** total object storage (negligible cost with S3 Intelligent-Tiering).
- **AI Traffic:** `4` Nebula calls/DAU -> `400,000` calls/day (~`5 RPS` avg, **`~25 RPS` peak**), handled by stateless ECS API tasks behind ALB.

---

## 6. Privacy-First Storage Tiers

| Room Lifecycle | Browser (SQLite / IDB) | ECS Relay + Redis | RabbitMQ -> S3 & PostgreSQL |
| :--- | :--- | :--- | :--- |
| **Private Ephemeral (Default, No Sign-In)** | Local cache (clearable on demand) | RAM + Redis Pub/Sub (purged `15 min` after empty) | **None** |
| **Saved Persistent (Signed-In Opt-In)** | Local offline mirror | RAM + SQLite WAL + Redis Pub/Sub | Async `planet.checkpoint` -> Encrypted S3 + RDS metadata |
| **Published to Explore (Selective)** | Local cache | Live room state (if active) | Async `planet.publish` -> Public RDS index + CloudFront; **Private Chat excluded by default** |

---

## 7. Built Today vs. Production AWS Scale-Out

> [!TIP]
> **Showcase Talking Point:** Every client-side foundation required for massive scale—**Yjs CRDT conflict resolution, offline persistence, Rust/WASM `O(N)` rendering, bounded AI context digests, and client-side AI diagram compilation**—is already implemented and running in ORBIT today.
>
> Scaling from the current single-node dev server (`server/relay.mjs`) to **100k DAU on AWS** swaps only the backend adapters—adding **ElastiCache Redis** for multi-pod WebSocket fan-out, **Amazon MQ (RabbitMQ)** for async snapshot compaction & exports, **RDS PostgreSQL + S3** for opt-in persistent/Explore storage, and **SQLite WAL** for local crash safety—with **zero rewrite of the collaborative workspace client**.
