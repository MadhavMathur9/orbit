import fs from "node:fs";
import path from "node:path";
import { createDiagnostic } from "../observability.mjs";

const SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const MAX_WAL_DELTAS_PER_ROOM = 500;

export async function createSqliteWalService({ dbPath, obs } = {}) {
  const resolvedPath = path.resolve(
    dbPath || process.env.SQLITE_WAL_PATH || path.join(process.cwd(), ".orbit-data", "relay-wal.sqlite")
  );
  const fallbackStore = new Map();
  let db = null;
  let mode = "fallback";
  let stmts = null;

  try {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    const sqlite = await import("node:sqlite");
    db = new sqlite.DatabaseSync(resolvedPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS room_wal_deltas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL,
        update_b64 TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_room_wal_slug ON room_wal_deltas (slug, id);
    `);

    stmts = {
      insert: db.prepare(
        "INSERT INTO room_wal_deltas (slug, update_b64, created_at) VALUES (?, ?, ?)"
      ),
      selectRoom: db.prepare(
        "SELECT update_b64 FROM room_wal_deltas WHERE slug = ? ORDER BY id ASC LIMIT ?"
      ),
      deleteRoom: db.prepare("DELETE FROM room_wal_deltas WHERE slug = ?"),
      countAll: db.prepare(
        "SELECT COUNT(*) AS deltas, COUNT(DISTINCT slug) AS rooms FROM room_wal_deltas"
      ),
      pruneOld: db.prepare(
        "DELETE FROM room_wal_deltas WHERE slug = ? AND id NOT IN (SELECT id FROM room_wal_deltas WHERE slug = ? ORDER BY id DESC LIMIT ?)"
      ),
    };
    mode = "live";
    obs?.logEvent("info", "sqlite_wal.ready", { dbPath: resolvedPath });
  } catch (err) {
    obs?.recordDiagnostic(
      createDiagnostic({
        code: "ORBIT_SQLITE_WAL_FALLBACK",
        severity: "warn",
        subsystem: "sqlite-wal",
        sourceFile: "server/services/sqlite-wal.mjs",
        summary: "SQLite WAL unavailable; using in-memory delta buffer.",
        rootCause: err instanceof Error ? err.message : "node:sqlite initialization failed",
        remediation: [
          "Ensure Node.js >= 22.5 is installed and SQLITE_WAL_PATH directory is writable.",
          "Check disk permissions on .orbit-data/ inside the container.",
        ],
        context: { dbPath: resolvedPath },
      })
    );
  }

  function assertSlug(slug) {
    if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
      throw createDiagnostic({
        code: "ORBIT_INVALID_SLUG",
        severity: "warn",
        subsystem: "sqlite-wal",
        sourceFile: "server/services/sqlite-wal.mjs",
        summary: "Rejected invalid room slug in SQLite WAL.",
        rootCause: "Slug must match ^[a-z0-9_-]{1,64}$.",
        remediation: ["Validate room slug at HTTP/WS ingress before calling sqliteWal."],
        statusCode: 400,
      });
    }
  }

  return {
    mode,
    appendDelta(slug, updateB64) {
      assertSlug(slug);
      if (typeof updateB64 !== "string" || !updateB64) return;
      if (db && stmts) {
        try {
          stmts.insert.run(slug, updateB64, Date.now());
          stmts.pruneOld.run(slug, slug, MAX_WAL_DELTAS_PER_ROOM);
          return;
        } catch (err) {
          obs?.recordDiagnostic(
            createDiagnostic({
              code: "ORBIT_SQLITE_WAL_WRITE_ERR",
              severity: "error",
              subsystem: "sqlite-wal",
              sourceFile: "server/services/sqlite-wal.mjs",
              summary: `Failed writing WAL delta for ${slug}`,
              rootCause: err instanceof Error ? err.message : "SQLite write error",
              remediation: ["Verify disk space and write permissions on SQLITE_WAL_PATH."],
              context: { slug },
            })
          );
        }
      }
      const list = fallbackStore.get(slug) || [];
      list.push(updateB64);
      if (list.length > MAX_WAL_DELTAS_PER_ROOM) {
        list.splice(0, list.length - MAX_WAL_DELTAS_PER_ROOM);
      }
      fallbackStore.set(slug, list);
    },

    loadRoomDeltas(slug) {
      assertSlug(slug);
      if (db && stmts) {
        try {
          const rows = stmts.selectRoom.all(slug, MAX_WAL_DELTAS_PER_ROOM);
          return rows.map((r) => String(r.update_b64));
        } catch {
          return [];
        }
      }
      return [...(fallbackStore.get(slug) || [])];
    },

    compactRoom(slug, mergedB64) {
      assertSlug(slug);
      if (typeof mergedB64 !== "string" || !mergedB64) return;
      if (db && stmts) {
        try {
          db.exec("BEGIN IMMEDIATE");
          stmts.deleteRoom.run(slug);
          stmts.insert.run(slug, mergedB64, Date.now());
          db.exec("COMMIT");
          return;
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback error
          }
          obs?.recordDiagnostic(
            createDiagnostic({
              code: "ORBIT_SQLITE_WAL_COMPACT_ERR",
              severity: "error",
              subsystem: "sqlite-wal",
              sourceFile: "server/services/sqlite-wal.mjs",
              summary: `Failed compacting WAL for ${slug}`,
              rootCause: err instanceof Error ? err.message : "SQLite compact failed",
              remediation: ["Check SQLite lock contention or disk space."],
              context: { slug },
            })
          );
        }
      }
      fallbackStore.set(slug, [mergedB64]);
    },

    purgeRoom(slug) {
      assertSlug(slug);
      if (db && stmts) {
        try {
          stmts.deleteRoom.run(slug);
        } catch {
          // ignore
        }
      }
      fallbackStore.delete(slug);
    },

    async healthCheck() {
      if (db && stmts) {
        const stats = stmts.countAll.get();
        return {
          status: "ok",
          mode: "live",
          details: {
            journalMode: "WAL",
            bufferedDeltas: Number(stats?.deltas || 0),
            activeRooms: Number(stats?.rooms || 0),
          },
        };
      }
      return {
        status: "ok",
        mode: "fallback",
        details: { activeRooms: fallbackStore.size },
      };
    },

    close() {
      try {
        db?.close();
      } catch {
        // ignore
      }
    },
  };
}
