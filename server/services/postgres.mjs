import pg from "pg";
import { createDiagnostic } from "../observability.mjs";
import { createSocialStore } from "./postgres-social.mjs";

const { Pool } = pg;
const SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const ALLOWED_VISIBILITIES = new Set(["private", "unlisted", "public"]);
const CATEGORY_RE = /^[a-zA-Z0-9][a-zA-Z0-9 &/_+-]{0,39}$/;

function sanitizeCategory(raw) {
  const clean = String(raw || "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (!clean || !CATEGORY_RE.test(clean)) return "engineering";
  return clean;
}

const DDL_MIGRATION = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT NOT NULL,
  auth_provider TEXT DEFAULT 'guest',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username)) WHERE username IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_oauth_accounts (
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_username TEXT NOT NULL DEFAULT '',
  provider_email TEXT,
  avatar_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_user_oauth_user ON user_oauth_accounts (user_id);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions (expires_at);

CREATE TABLE IF NOT EXISTS friend_requests (
  id TEXT PRIMARY KEY,
  from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (from_user_id, to_user_id)
);
CREATE INDEX IF NOT EXISTS idx_friend_req_to ON friend_requests (to_user_id, status);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'accepted',
  invited_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members (user_id);

CREATE TABLE IF NOT EXISTS planets (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'engineering',
  visibility TEXT NOT NULL DEFAULT 'private',
  lifecycle TEXT NOT NULL DEFAULT 'ephemeral',
  knock_gate BOOLEAN NOT NULL DEFAULT FALSE,
  owner_handle TEXT,
  host_secret_hash TEXT,
  latest_s3_snapshot_key TEXT,
  published_json JSONB,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || coalesce(category, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_planets_visibility_updated ON planets (visibility, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_planets_search_vector ON planets USING GIN (search_vector);

CREATE TABLE IF NOT EXISTS planet_members (
  planet_slug TEXT NOT NULL REFERENCES planets(slug) ON DELETE CASCADE,
  peer_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (planet_slug, peer_id)
);

CREATE TABLE IF NOT EXISTS planet_snapshots (
  id BIGSERIAL PRIMARY KEY,
  planet_slug TEXT NOT NULL REFERENCES planets(slug) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  s3_key TEXT NOT NULL,
  byte_size INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  id BIGSERIAL PRIMARY KEY,
  trace_id TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_chars INTEGER NOT NULL DEFAULT 0,
  response_chars INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS moderation_reports (
  id BIGSERIAL PRIMARY KEY,
  planet_slug TEXT NOT NULL,
  category TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

function sanitizePlanetInput(raw = {}) {
  const slug = String(raw.slug || "").trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw createDiagnostic({
      code: "ORBIT_INVALID_PLANET_SLUG",
      severity: "warn",
      subsystem: "postgres",
      sourceFile: "server/services/postgres.mjs",
      summary: "Invalid planet slug format.",
      rootCause: "Slug must contain 1-64 lowercase alphanumeric, dash, or underscore characters.",
      remediation: ["Pass a slug matching ^[a-z0-9_-]{1,64}$."],
      statusCode: 400,
    });
  }
  const visibility = ALLOWED_VISIBILITIES.has(raw.visibility) ? raw.visibility : "private";
  const category = sanitizeCategory(raw.category);
  const lifecycle = raw.lifecycle === "persistent" ? "persistent" : "ephemeral";
  return {
    slug,
    title: String(raw.title || `Planet ${slug.toUpperCase()}`).trim().slice(0, 120),
    description: String(raw.description || "").trim().slice(0, 600),
    category,
    visibility,
    lifecycle,
    knockGate: Boolean(raw.knockGate),
    ownerHandle: raw.ownerHandle ? String(raw.ownerHandle).trim().slice(0, 64) : null,
    hostSecretHash: raw.hostSecretHash ? String(raw.hostSecretHash).slice(0, 128) : null,
    published: raw.published && typeof raw.published === "object" ? raw.published : null,
    archived: Boolean(raw.archived),
  };
}

function rowToPublicPlanet(row) {
  if (!row) return null;
  return {
    slug: row.slug,
    title: row.title,
    description: row.description,
    category: row.category,
    visibility: row.visibility,
    lifecycle: row.lifecycle,
    knockGate: Boolean(row.knock_gate),
    ownerHandle: row.owner_handle || null,
    latestSnapshotKey: row.latest_s3_snapshot_key || null,
    published: row.published_json || undefined,
    archived: Boolean(row.archived),
    createdAt: new Date(row.created_at).getTime(),
    updatedAt: new Date(row.updated_at).getTime(),
  };
}

export async function createPostgresService({ url, obs } = {}) {
  const databaseUrl = (url || process.env.DATABASE_URL || "").trim();
  let pool = null;
  let mode = "fallback";
  const memPlanets = new Map();
  const memSnapshots = new Map();
  const memReports = [];
  let memAiCalls = 0;

  if (databaseUrl) {
    try {
      pool = new Pool({
        connectionString: databaseUrl,
        max: 15,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 4_000,
        ssl:
          process.env.DATABASE_SSL === "true"
            ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" }
            : undefined,
      });

      pool.on("error", (err) => {
        obs?.recordDiagnostic(
          createDiagnostic({
            code: "ORBIT_POSTGRES_POOL_ERR",
            severity: "error",
            subsystem: "postgres",
            sourceFile: "server/services/postgres.mjs",
            summary: "Unexpected PostgreSQL pool error",
            rootCause: err?.message || "Idle PostgreSQL client disconnected",
            remediation: ["Verify PostgreSQL container/RDS health and connection limits."],
          })
        );
      });

      await pool.query("SELECT 1");
      await pool.query(DDL_MIGRATION);
      mode = "live";
      obs?.logEvent("info", "postgres.ready", { mode: "live" });
    } catch (err) {
      obs?.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_POSTGRES_FALLBACK",
          severity: "warn",
          subsystem: "postgres",
          sourceFile: "server/services/postgres.mjs",
          summary: "PostgreSQL unreachable; using in-memory planet registry fallback.",
          rootCause: err instanceof Error ? err.message : "PostgreSQL connection failed",
          remediation: [
            "Check DATABASE_URL credentials and ensure Postgres is running (docker compose up -d).",
          ],
        })
      );
      try {
        await pool?.end();
      } catch {
        // ignore
      }
      pool = null;
      mode = "fallback";
    }
  }

  const social = createSocialStore({
    getMode: () => mode,
    getPool: () => pool,
    rowToPublicPlanet,
    memPlanets,
  });

  return {
    mode,
    ...social,

    async upsertPlanet(raw) {
      const p = sanitizePlanetInput(raw);
      if (mode === "live" && pool) {
        const res = await pool.query(
          `INSERT INTO planets (
             slug, title, description, category, visibility, lifecycle,
             knock_gate, owner_handle, host_secret_hash, published_json, archived, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
           ON CONFLICT (slug) DO UPDATE SET
             title = EXCLUDED.title,
             description = EXCLUDED.description,
             category = EXCLUDED.category,
             visibility = EXCLUDED.visibility,
             lifecycle = EXCLUDED.lifecycle,
             knock_gate = EXCLUDED.knock_gate,
             owner_handle = COALESCE(EXCLUDED.owner_handle, planets.owner_handle),
             published_json = COALESCE(EXCLUDED.published_json, planets.published_json),
             archived = EXCLUDED.archived,
             updated_at = NOW()
           RETURNING *`,
          [
            p.slug,
            p.title,
            p.description,
            p.category,
            p.visibility,
            p.lifecycle,
            p.knockGate,
            p.ownerHandle,
            p.hostSecretHash,
            p.published ? JSON.stringify(p.published) : null,
            p.archived,
          ]
        );
        return rowToPublicPlanet(res.rows[0]);
      }

      const now = Date.now();
      const existing = memPlanets.get(p.slug);
      const saved = {
        ...p,
        hostSecretHash: existing?.hostSecretHash || p.hostSecretHash,
        latestSnapshotKey: existing?.latestSnapshotKey || null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      memPlanets.set(p.slug, saved);
      const { hostSecretHash: _omit, ...publicCopy } = saved;
      return publicCopy;
    },

    async getPlanetBySlug(slug) {
      if (!SLUG_RE.test(String(slug || ""))) return null;
      if (mode === "live" && pool) {
        const res = await pool.query("SELECT * FROM planets WHERE slug = $1", [slug]);
        return rowToPublicPlanet(res.rows[0]);
      }
      const item = memPlanets.get(slug);
      if (!item) return null;
      const { hostSecretHash: _omit, ...publicCopy } = item;
      return publicCopy;
    },

    async getPlanetHostSecretHash(slug) {
      if (!SLUG_RE.test(String(slug || ""))) return null;
      if (mode === "live" && pool) {
        const res = await pool.query("SELECT host_secret_hash FROM planets WHERE slug = $1", [slug]);
        return res.rows[0]?.host_secret_hash || null;
      }
      return memPlanets.get(slug)?.hostSecretHash || null;
    },

    async listPublicPlanets({ q = "", category = "", limit = 40 } = {}) {
      const safeLimit = Math.min(100, Math.max(1, Number(limit) || 40));
      const cleanQ = String(q || "").trim().slice(0, 120);
      const rawCat = String(category || "").trim().replace(/\s+/g, " ").slice(0, 40);
      const cleanCat = rawCat && CATEGORY_RE.test(rawCat) ? rawCat : "";

      if (mode === "live" && pool) {
        const params = [];
        const clauses = ["visibility = 'public'", "archived = FALSE"];
        if (cleanCat) {
          params.push(cleanCat);
          clauses.push(`LOWER(category) = LOWER($${params.length})`);
        }
        if (cleanQ) {
          params.push(cleanQ);
          clauses.push(
            `(search_vector @@ plainto_tsquery('english', $${params.length}) OR title ILIKE '%' || $${params.length} || '%')`
          );
        }
        params.push(safeLimit);
        const sql = `SELECT * FROM planets WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT $${params.length}`;
        const res = await pool.query(sql, params);
        return res.rows.map(rowToPublicPlanet);
      }

      const lowerQ = cleanQ.toLowerCase();
      const lowerCat = cleanCat.toLowerCase();
      return Array.from(memPlanets.values())
        .filter((p) => {
          if (p.visibility !== "public" || p.archived) return false;
          if (lowerCat && String(p.category || "").toLowerCase() !== lowerCat) return false;
          if (lowerQ && !`${p.title} ${p.description} ${p.category}`.toLowerCase().includes(lowerQ)) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, safeLimit)
        .map(({ hostSecretHash: _omit, ...rest }) => rest);
    },

    async deletePlanet(slug) {
      if (!SLUG_RE.test(String(slug || ""))) return false;
      if (mode === "live" && pool) {
        const res = await pool.query("DELETE FROM planets WHERE slug = $1", [slug]);
        return (res.rowCount || 0) > 0;
      }
      return memPlanets.delete(slug);
    },

    async recordSnapshot({ slug, version, s3Key, byteSize }) {
      if (!SLUG_RE.test(String(slug || ""))) return;
      if (mode === "live" && pool) {
        await pool.query(
          `INSERT INTO planet_snapshots (planet_slug, version, s3_key, byte_size)
           VALUES ($1, $2, $3, $4)`,
          [slug, Number(version) || 1, String(s3Key), Number(byteSize) || 0]
        );
        await pool.query(
          `UPDATE planets SET latest_s3_snapshot_key = $2, updated_at = NOW() WHERE slug = $1`,
          [slug, String(s3Key)]
        );
        return;
      }
      const list = memSnapshots.get(slug) || [];
      list.push({ version, s3Key, byteSize, createdAt: Date.now() });
      memSnapshots.set(slug, list.slice(-20));
      const existing = memPlanets.get(slug);
      if (existing) existing.latestSnapshotKey = s3Key;
    },

    async recordAiUsage({ traceId, model, promptChars, responseChars, durationMs }) {
      if (mode === "live" && pool) {
        await pool.query(
          `INSERT INTO ai_usage_ledger (trace_id, model, prompt_chars, response_chars, duration_ms)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            String(traceId || "").slice(0, 64),
            String(model || "").slice(0, 64),
            Number(promptChars) || 0,
            Number(responseChars) || 0,
            Number(durationMs) || 0,
          ]
        );
        return;
      }
      memAiCalls += 1;
    },

    async createReport({ slug, category, notes }) {
      if (!SLUG_RE.test(String(slug || ""))) return;
      const cleanCat = String(category || "other").slice(0, 48);
      const cleanNotes = String(notes || "").slice(0, 600);
      if (mode === "live" && pool) {
        await pool.query(
          `INSERT INTO moderation_reports (planet_slug, category, notes) VALUES ($1, $2, $3)`,
          [slug, cleanCat, cleanNotes]
        );
        return;
      }
      memReports.push({ slug, category: cleanCat, notes: cleanNotes, createdAt: Date.now() });
    },

    async healthCheck() {
      if (mode === "live" && pool) {
        await pool.query("SELECT 1");
        return {
          status: "ok",
          mode: "live",
          details: { totalPoolCount: pool.totalCount, idleCount: pool.idleCount },
        };
      }
      return {
        status: "ok",
        mode: "fallback",
        details: { inMemoryPlanets: memPlanets.size, aiCalls: memAiCalls },
      };
    },

    async close() {
      try {
        await pool?.end();
      } catch {
        // ignore
      }
    },
  };
}
