import * as Y from "yjs";
import { OrbitObservability, createDiagnostic } from "./observability.mjs";
import { createPostgresService } from "./services/postgres.mjs";
import { createRabbitMqService } from "./services/rabbitmq.mjs";
import { createRedisService } from "./services/redis.mjs";
import { createS3Service } from "./services/s3.mjs";
import { createSqliteWalService } from "./services/sqlite-wal.mjs";

export function registerWorkerHandlers({ postgres, s3, sqliteWal, obs }) {
  return {
    async "planet.checkpoint"(payload) {
      const slug = String(payload?.slug || "").trim().toLowerCase();
      if (!slug) return;
      const version = Number(payload?.version) || Math.floor(Date.now() / 1000);
      const deltas = Array.isArray(payload?.updates) && payload.updates.length
        ? payload.updates
        : sqliteWal.loadRoomDeltas(slug);
      if (!deltas.length) return;

      try {
        const buffers = deltas
          .filter((d) => typeof d === "string" && d.length > 0)
          .map((d) => Uint8Array.from(Buffer.from(d, "base64")));
        if (!buffers.length) return;

        const merged = buffers.length === 1 ? buffers[0] : Y.mergeUpdates(buffers);
        const stored = await s3.putEncryptedSnapshot(slug, version, Buffer.from(merged));
        await postgres.recordSnapshot({
          slug,
          version,
          s3Key: stored.s3Key,
          byteSize: stored.byteSize,
        });
        sqliteWal.compactRoom(slug, Buffer.from(merged).toString("base64"));
        obs?.logEvent("info", "worker.checkpoint.ok", {
          slug,
          version,
          byteSize: stored.byteSize,
          storageMode: stored.mode,
        });
      } catch (err) {
        obs?.recordDiagnostic(
          createDiagnostic({
            code: "ORBIT_WORKER_CHECKPOINT_ERR",
            severity: "error",
            subsystem: "worker",
            sourceFile: "server/worker.mjs",
            summary: `Checkpoint archival failed for planet "${slug}"`,
            rootCause: err instanceof Error ? err.message : "Snapshot merge/upload error",
            remediation: [
              "Check S3 credentials and Postgres connectivity in /api/health.",
              "Verify Yjs updates in SQLite WAL are valid base64 buffers.",
            ],
            context: { slug, deltaCount: deltas.length },
          })
        );
        throw err;
      }
    },

    async "planet.publish"(payload) {
      if (!payload?.slug) return;
      // Selective publishing invariant: never persist private chat unless explicitly opted in
      const published = payload.published && typeof payload.published === "object"
        ? { ...payload.published, includeChat: Boolean(payload.published.includeChat) }
        : undefined;
      await postgres.upsertPlanet({
        ...payload,
        visibility: "public",
        published,
      });
      obs?.logEvent("info", "worker.publish.indexed", { slug: payload.slug });
    },

    async "export.request"(payload) {
      obs?.logEvent("info", "worker.export.processed", {
        slug: payload?.slug || "unknown",
        format: payload?.format || "orbit",
      });
    },

    async "nebula.usage"(payload) {
      await postgres.recordAiUsage({
        traceId: payload?.traceId || "",
        model: payload?.model || "unknown",
        promptChars: payload?.promptChars || 0,
        responseChars: payload?.responseChars || 0,
        durationMs: payload?.durationMs || 0,
      });
    },
  };
}

// Standalone worker execution: `node server/worker.mjs`
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith("worker.mjs") || process.argv[1].endsWith("worker"));

if (isDirectRun) {
  (async () => {
    const obs = new OrbitObservability({ service: "orbit-worker" });
    obs.installProcessHooks();
    const [sqliteWal, redis, rabbitmq, postgres, s3] = await Promise.all([
      createSqliteWalService({ obs }),
      createRedisService({ obs }),
      createRabbitMqService({ obs }),
      createPostgresService({ obs }),
      createS3Service({ obs }),
    ]);
    await rabbitmq.startConsumers(registerWorkerHandlers({ postgres, s3, sqliteWal, redis, obs }));
    obs.logEvent("info", "worker.started", {
      postgres: postgres.mode,
      redis: redis.mode,
      rabbitmq: rabbitmq.mode,
      s3: s3.mode,
      sqliteWal: sqliteWal.mode,
    });
  })();
}
