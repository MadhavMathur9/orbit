import Redis from "ioredis";
import { createDiagnostic } from "../observability.mjs";

const PRESENCE_TTL_SEC = 45;

export async function createRedisService({ url, podId, obs } = {}) {
  const redisUrl = (url || process.env.REDIS_URL || "").trim();
  const originPodId = podId || obs?.podId || `pod-${process.pid}`;

  let pub = null;
  let sub = null;
  let mode = "fallback";

  const channelHandlers = new Map();
  const memRateLimits = new Map();
  const memPresence = new Map();

  // Periodic cleanup for fallback maps
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of memRateLimits.entries()) {
      if (entry.resetAt <= now) memRateLimits.delete(k);
    }
    for (const [slug, peers] of memPresence.entries()) {
      for (const [pid, exp] of peers.entries()) {
        if (exp <= now) peers.delete(pid);
      }
      if (peers.size === 0) memPresence.delete(slug);
    }
  }, 30_000);
  cleanupTimer.unref?.();

  if (redisUrl) {
    try {
      const commonOpts = {
        maxRetriesPerRequest: 2,
        enableReadyCheck: true,
        connectTimeout: 4000,
        retryStrategy(times) {
          return Math.min(times * 400, 5000);
        },
      };
      pub = new Redis(redisUrl, commonOpts);
      sub = new Redis(redisUrl, commonOpts);

      pub.on("error", (err) => {
        obs?.recordDiagnostic(
          createDiagnostic({
            code: "ORBIT_REDIS_PUB_ERR",
            severity: "warn",
            subsystem: "redis",
            sourceFile: "server/services/redis.mjs",
            summary: "Redis publisher connection error",
            rootCause: err?.message || "Cannot reach Redis server",
            remediation: [
              "Check REDIS_URL and ensure the Redis container/ElastiCache cluster is healthy.",
              "Verify security group allows TCP 6379 from the Orbit compute tier.",
            ],
          })
        );
      });
      sub.on("error", () => {
        // Avoid duplicate storm; pub error already logs diagnostic
      });

      sub.on("message", (channel, raw) => {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.podId === originPodId) return;
          const handlers = channelHandlers.get(channel);
          if (handlers) {
            for (const fn of handlers) fn(parsed);
          }
        } catch {
          // ignore malformed pubsub message
        }
      });

      await Promise.race([
        pub.ping(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Redis ping timeout")), 3500)),
      ]);
      mode = "live";
      obs?.logEvent("info", "redis.ready", { mode: "live" });
    } catch (err) {
      obs?.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_REDIS_FALLBACK",
          severity: "warn",
          subsystem: "redis",
          sourceFile: "server/services/redis.mjs",
          summary: "Redis unreachable at startup; falling back to local memory.",
          rootCause: err instanceof Error ? err.message : "Redis connection failed",
          remediation: [
            "Verify REDIS_URL is reachable or unset REDIS_URL for single-node local mode.",
          ],
        })
      );
      try {
        pub?.disconnect();
        sub?.disconnect();
      } catch {
        // ignore
      }
      pub = null;
      sub = null;
      mode = "fallback";
    }
  }

  return {
    mode,
    podId: originPodId,

    async publish(channel, payload) {
      if (mode !== "live" || !pub) return;
      try {
        await pub.publish(channel, JSON.stringify({ ...payload, podId: originPodId }));
      } catch {
        // Best-effort fan-out; local room delivery still succeeds
      }
    },

    async subscribe(channel, handler) {
      let set = channelHandlers.get(channel);
      const isFirst = !set;
      if (!set) {
        set = new Set();
        channelHandlers.set(channel, set);
      }
      set.add(handler);
      if (isFirst && mode === "live" && sub) {
        try {
          await sub.subscribe(channel);
        } catch {
          // ignore
        }
      }
      return async () => {
        const s = channelHandlers.get(channel);
        if (!s) return;
        s.delete(handler);
        if (s.size === 0) {
          channelHandlers.delete(channel);
          if (mode === "live" && sub) {
            try {
              await sub.unsubscribe(channel);
            } catch {
              // ignore
            }
          }
        }
      };
    },

    async setPeerPresence(slug, peerId) {
      if (mode === "live" && pub) {
        try {
          const key = `orbit:presence:${slug}`;
          const now = Date.now();
          await pub
            .multi()
            .zadd(key, now, peerId)
            .zremrangebyscore(key, 0, now - PRESENCE_TTL_SEC * 1000)
            .expire(key, PRESENCE_TTL_SEC * 2)
            .sadd("orbit:active_rooms", slug)
            .exec();
          return;
        } catch {
          // fall through to memory
        }
      }
      let peers = memPresence.get(slug);
      if (!peers) {
        peers = new Map();
        memPresence.set(slug, peers);
      }
      peers.set(peerId, Date.now() + PRESENCE_TTL_SEC * 1000);
    },

    async removePeerPresence(slug, peerId) {
      if (mode === "live" && pub) {
        try {
          const key = `orbit:presence:${slug}`;
          await pub.zrem(key, peerId);
          const remaining = await pub.zcard(key);
          if (remaining === 0) {
            await pub.srem("orbit:active_rooms", slug);
          }
          return;
        } catch {
          // fall through
        }
      }
      const peers = memPresence.get(slug);
      if (peers) {
        peers.delete(peerId);
        if (peers.size === 0) memPresence.delete(slug);
      }
    },

    async getActiveRoomCounts() {
      const counts = {};
      if (mode === "live" && pub) {
        try {
          const slugs = await pub.smembers("orbit:active_rooms");
          const now = Date.now();
          const pipeline = pub.pipeline();
          for (const slug of slugs) {
            const key = `orbit:presence:${slug}`;
            pipeline.zremrangebyscore(key, 0, now - PRESENCE_TTL_SEC * 1000);
            pipeline.zcard(key);
          }
          const results = await pipeline.exec();
          for (let i = 0; i < slugs.length; i++) {
            const count = Number(results?.[i * 2 + 1]?.[1] || 0);
            if (count > 0) counts[slugs[i]] = count;
          }
          return counts;
        } catch {
          // fallback
        }
      }
      const now = Date.now();
      for (const [slug, peers] of memPresence.entries()) {
        let active = 0;
        for (const exp of peers.values()) {
          if (exp > now) active += 1;
        }
        if (active > 0) counts[slug] = active;
      }
      return counts;
    },

    async checkRateLimit(bucketKey, maxRequests, windowSec) {
      if (mode === "live" && pub) {
        try {
          const key = `orbit:rl:${bucketKey}`;
          const count = await pub.incr(key);
          if (count === 1) {
            await pub.expire(key, windowSec);
          }
          const ttl = await pub.ttl(key);
          return {
            allowed: count <= maxRequests,
            remaining: Math.max(0, maxRequests - count),
            resetInSec: ttl > 0 ? ttl : windowSec,
          };
        } catch {
          // fallback to memory
        }
      }
      const now = Date.now();
      let entry = memRateLimits.get(bucketKey);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowSec * 1000 };
        memRateLimits.set(bucketKey, entry);
      }
      entry.count += 1;
      return {
        allowed: entry.count <= maxRequests,
        remaining: Math.max(0, maxRequests - entry.count),
        resetInSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    },

    async healthCheck() {
      if (mode === "live" && pub) {
        const pong = await pub.ping();
        return {
          status: pong === "PONG" ? "ok" : "degraded",
          mode: "live",
          details: { subscribedChannels: channelHandlers.size },
        };
      }
      return {
        status: "ok",
        mode: "fallback",
        details: { trackedRooms: memPresence.size },
      };
    },

    async close() {
      clearInterval(cleanupTimer);
      try {
        await pub?.quit();
        await sub?.quit();
      } catch {
        // ignore
      }
    },
  };
}
