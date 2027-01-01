import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { createAuthController } from "./auth.mjs";
import { attachGeminiMiddleware, getServerGeminiKey } from "./gemini-handler.mjs";
import {
  OrbitObservability,
  createDiagnostic,
  createTraceId,
  isDiagnosticsAuthorized,
} from "./observability.mjs";
import { createPostgresService } from "./services/postgres.mjs";
import { createRabbitMqService } from "./services/rabbitmq.mjs";
import { createRedisService } from "./services/redis.mjs";
import { createS3Service } from "./services/s3.mjs";
import { createSqliteWalService } from "./services/sqlite-wal.mjs";
import { registerWorkerHandlers } from "./worker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.resolve(ROOT_DIR, "dist");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";
const GRACE_MS = 15 * 60 * 1000;
const MAX_ROOM_UPDATES = 400;
const COMPACT_THRESHOLD = 60;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_ROOM_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_ACTIVE_ROOMS = 2000;
const MAX_WS_MSGS_PER_SEC = 60;
const MAX_WS_PER_IP = 30;
const SYNC_REQ_COOLDOWN_MS = 5000;
const SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const PEER_RE = /^[a-zA-Z0-9_-]{1,64}$/;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".wasm", ".txt"]);

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com https://esm.sh",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self' ws: wss: https://api.audius.co https://*.audius.co https://fonts.googleapis.com https://fonts.gstatic.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

function hashSecret(secret) {
  return crypto.createHash("sha256").update(String(secret || "")).digest("hex");
}

function timingSafeHexEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
  } catch {
    return false;
  }
}

function applySecurityHeaders(req, res, traceId) {
  res.setHeader("X-Orbit-Trace-Id", traceId);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)");
  res.setHeader("Content-Security-Policy", CSP_HEADER);
  const proto = String(req.headers["x-forwarded-proto"] || "");
  if (proto === "https" || process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function getClientIp(req) {
  if (process.env.TRUST_PROXY === "true") {
    const cfViewer = String(req.headers["cloudfront-viewer-address"] || "").trim();
    if (cfViewer) return cfViewer.replace(/:\d+$/, "");
    const parts = String(req.headers["x-forwarded-for"] || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || "unknown";
}

function isOriginAllowed(req) {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return true; // non-browser clients (evals/CLI)
  const allowEnv = String(process.env.ORBIT_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowEnv.includes(origin)) return true;
  try {
    const parsedOrigin = new URL(origin);
    const reqHost = String(req.headers.host || "").trim().toLowerCase();
    if (reqHost && parsedOrigin.host.toLowerCase() === reqHost) return true;
    if (
      process.env.NODE_ENV !== "production" &&
      (parsedOrigin.hostname === "127.0.0.1" || parsedOrigin.hostname === "localhost")
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isValidYjsUpdateBase64(b64) {
  if (typeof b64 !== "string" || b64.length === 0 || b64.length > MAX_WS_PAYLOAD_BYTES) {
    return false;
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(b64)) {
    return false;
  }
  try {
    const buf = Uint8Array.from(Buffer.from(b64, "base64"));
    if (buf.length === 0 || buf.length > MAX_WS_PAYLOAD_BYTES) return false;
    Y.decodeUpdate(buf);
    return true;
  } catch {
    return false;
  }
}

function isSpaRoute(pathname) {
  if (
    pathname === "/" ||
    pathname === "/explore" ||
    pathname === "/dashboard" ||
    pathname === "/signin" ||
    pathname === "/register" ||
    pathname === "/signup" ||
    pathname === "/account"
  ) {
    return true;
  }
  return (
    /^\/p\/[a-zA-Z0-9_-]{1,64}$/.test(pathname) ||
    /^\/u\/[a-zA-Z0-9_]{2,32}$/.test(pathname)
  );
}

export async function startOrbitServer({ port = PORT, host = HOST } = {}) {
  const obs = new OrbitObservability({ service: "orbit-server" });
  obs.installProcessHooks();

  const [sqliteWal, redis, rabbitmq, postgres, s3] = await Promise.all([
    createSqliteWalService({ obs }),
    createRedisService({ obs }),
    createRabbitMqService({ obs }),
    createPostgresService({ obs }),
    createS3Service({ obs }),
  ]);

  const authController = createAuthController({
    postgres,
    redis,
    obs,
    sendJson,
    readJsonBody,
    getClientIp,
    isOriginAllowed,
  });

  if (process.env.EMBEDDED_WORKER !== "false") {
    await rabbitmq.startConsumers(registerWorkerHandlers({ postgres, s3, sqliteWal, redis, obs }));
  }

  const dependencyRegistry = {
    postgres,
    redis,
    rabbitmq,
    sqlite: sqliteWal,
    s3,
    gemini: {
      async healthCheck() {
        const ok = Boolean(getServerGeminiKey());
        return { status: ok ? "ok" : "degraded", mode: ok ? "live" : "unconfigured" };
      },
    },
  };

  // In-memory compressed static file cache for ultra-fast responses
  const staticCache = new Map();
  function getStaticAsset(filePath) {
    let cached = staticCache.get(filePath);
    if (cached) return cached;
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const ext = path.extname(filePath).toLowerCase();
    const raw = fs.readFileSync(filePath);
    const entry = {
      ext,
      mime: MIME_TYPES[ext] || "application/octet-stream",
      raw,
      br: null,
      gz: null,
      etag: `"${crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16)}"`,
    };
    if (COMPRESSIBLE_EXTS.has(ext) && raw.length >= 1024 && raw.length <= 4 * 1024 * 1024) {
      entry.br = zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
      });
      entry.gz = zlib.gzipSync(raw, { level: 6 });
    }
    if (staticCache.size < 120) {
      staticCache.set(filePath, entry);
    }
    return entry;
  }

  function serveStatic(req, res, pathname) {
    let safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    try {
      safeRel = decodeURIComponent(safeRel);
    } catch {
      res.statusCode = 400;
      res.end("Bad Request");
      return;
    }

    if (safeRel.includes("\0") || safeRel.includes("..")) {
      res.statusCode = 400;
      res.end("Bad Request");
      return;
    }

    let targetPath = path.resolve(DIST_DIR, safeRel);
    if (targetPath !== DIST_DIR && !targetPath.startsWith(DIST_DIR + path.sep)) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }

    let asset = getStaticAsset(targetPath);
    if (!asset && isSpaRoute(pathname)) {
      targetPath = path.resolve(DIST_DIR, "index.html");
      asset = getStaticAsset(targetPath);
    }

    if (!asset) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, code: "ORBIT_NOT_FOUND", summary: "Resource not found." }));
      return;
    }

    if (req.headers["if-none-match"] === asset.etag) {
      res.statusCode = 304;
      res.end();
      return;
    }

    const isHashedAsset = pathname.startsWith("/assets/") || pathname === "/orbit_sim.wasm";
    res.setHeader("Content-Type", asset.mime);
    res.setHeader("ETag", asset.etag);
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader(
      "Cache-Control",
      isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache"
    );

    const acceptEnc = String(req.headers["accept-encoding"] || "");
    if (asset.br && acceptEnc.includes("br")) {
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Content-Length", String(asset.br.length));
      res.end(req.method === "HEAD" ? undefined : asset.br);
      return;
    }
    if (asset.gz && acceptEnc.includes("gzip")) {
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", String(asset.gz.length));
      res.end(req.method === "HEAD" ? undefined : asset.gz);
      return;
    }
    res.setHeader("Content-Length", String(asset.raw.length));
    res.end(req.method === "HEAD" ? undefined : asset.raw);
  }

  // Gemini middleware adapter (Connect-style)
  let geminiHandlerFn = null;
  attachGeminiMiddleware(
    {
      use(fn) {
        geminiHandlerFn = fn;
      },
    },
    { redis, rabbitmq, obs }
  );

  // Active WebSocket room map
  const rooms = new Map();
  const ipWsCounts = new Map();

  function sendWsJson(ws, payload) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  function broadcastRoom(room, excludePeerId, payload) {
    const encoded = JSON.stringify(payload);
    for (const [pid, peer] of room.peers.entries()) {
      if (pid !== excludePeerId && peer.ws.readyState === 1) {
        peer.ws.send(encoded);
      }
    }
  }

  async function getOrCreateRoom(slug) {
    let room = rooms.get(slug);
    if (!room) {
      const recovered = sqliteWal.loadRoomDeltas(slug);
      room = {
        slug,
        peers: new Map(),
        updates: recovered,
        captainPeerId: null,
        timer: null,
        unsubDelta: null,
        unsubControl: null,
        dirtyCount: 0,
      };
      rooms.set(slug, room);

      room.unsubDelta = await redis.subscribe(`planet:${slug}:deltas`, (msg) => {
        if (typeof msg?.update === "string") {
          room.updates.push(msg.update);
          if (room.updates.length > MAX_ROOM_UPDATES) {
            room.updates.splice(0, room.updates.length - MAX_ROOM_UPDATES);
          }
          broadcastRoom(room, msg.from || "", {
            type: "yjs-update",
            from: msg.from || "remote-pod",
            update: msg.update,
          });
        }
      });

      room.unsubControl = await redis.subscribe(`planet:${slug}:control`, (msg) => {
        if (msg?.type) {
          broadcastRoom(room, msg.from || "", {
            type: msg.type,
            from: msg.from || "remote-pod",
            payload: msg.payload,
          });
        }
      });
    }
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
    return room;
  }

  function compactRoomInMemory(room) {
    if (room.updates.length < 2) return;
    try {
      const buffers = room.updates.map((u) => Uint8Array.from(Buffer.from(u, "base64")));
      const merged = Y.mergeUpdates(buffers);
      const b64 = Buffer.from(merged).toString("base64");
      room.updates = [b64];
      sqliteWal.compactRoom(room.slug, b64);
    } catch {
      // Keep raw updates if merge encounters malformed client frame
    }
  }

  const server = http.createServer(async (req, res) => {
    const t0 = performance.now();
    const traceId = String(req.headers["x-orbit-trace-id"] || "").trim() || createTraceId();
    obs.counters.httpRequests += 1;
    applySecurityHeaders(req, res, traceId);

    res.on("finish", () => {
      obs.recordLatency("http", performance.now() - t0);
      if (res.statusCode >= 500) obs.counters.httpErrors += 1;
    });

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || "/", "http://orbit.local");
    } catch {
      sendJson(res, 400, { ok: false, code: "ORBIT_BAD_URL", traceId });
      return;
    }
    const pathname = parsedUrl.pathname;

    try {
      // 1. Health & AI Observability Endpoints
      if (pathname === "/api/health" && req.method === "GET") {
        const health = await obs.buildHealthPayload(dependencyRegistry);
        health.realtime = {
          activeRooms: rooms.size,
          activePeers: Array.from(rooms.values()).reduce((sum, r) => sum + r.peers.size, 0),
        };
        sendJson(res, health.ok ? 200 : 503, health);
        return;
      }

      if (pathname === "/api/diagnostics" && req.method === "GET") {
        if (!isDiagnosticsAuthorized(req)) {
          const diag = createDiagnostic({
            code: "ORBIT_DIAGNOSTICS_UNAUTHORIZED",
            severity: "warn",
            subsystem: "observability",
            sourceFile: "server/index.mjs",
            summary: "Diagnostics endpoint requires authorization.",
            rootCause: "Missing or invalid X-Orbit-Diagnostics-Token header.",
            remediation: [
              "Pass header X-Orbit-Diagnostics-Token matching ORBIT_DIAGNOSTICS_TOKEN.",
            ],
            traceId,
            statusCode: 403,
          });
          sendJson(res, 403, diag.toPublicJSON());
          return;
        }
        const report = await obs.buildAiDiagnosticsReport(dependencyRegistry, {
          activeRooms: rooms.size,
          activePeers: Array.from(rooms.values()).reduce((sum, r) => sum + r.peers.size, 0),
        });
        sendJson(res, 200, report);
        return;
      }

      if (pathname === "/api/diagnostics/client" && req.method === "POST") {
        const rl = await redis.checkRateLimit(`diag:${getClientIp(req)}`, 30, 60);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, code: "ORBIT_DIAG_RATE_LIMITED" });
          return;
        }
        const body = await readJsonBody(req, 16 * 1024);
        const saved = obs.recordClientDiagnostic(body, traceId);
        sendJson(res, 202, { ok: true, traceId: saved.traceId });
        return;
      }

      // 2. Nebula AI Proxy (/api/gemini/*)
      if (pathname.startsWith("/api/gemini/") && geminiHandlerFn) {
        let calledNext = false;
        await geminiHandlerFn(req, res, () => {
          calledNext = true;
        });
        if (!calledNext) return;
      }

      // 2a. Authentication, OAuth SSO, Account, Friends & Teams REST APIs
      if (await authController.handleHttpRequest({ req, res, parsedUrl, traceId })) {
        return;
      }

      // 2b. WebRTC ICE / Dynamic Ephemeral TURN Credentials (RFC 5766 HMAC-SHA1)
      if (pathname === "/api/voice/ice-servers" && req.method === "GET") {
        const rl = await redis.checkRateLimit(`ice:${getClientIp(req)}`, 30, 60);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED", traceId });
          return;
        }
        const iceServers = [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: "stun:stun1.l.google.com:19302" },
          { urls: "stun:stun.cloudflare.com:3478" },
        ];
        const turnHost = (process.env.TURN_PUBLIC_HOST || process.env.TURN_HOST || "").trim();
        const turnSecret = (process.env.TURN_SHARED_SECRET || "").trim();
        const turnPort = Number(process.env.TURN_PORT || 3478);
        if (turnHost && turnSecret) {
          const ttlSec = 3600;
          const username = `${Math.floor(Date.now() / 1000) + ttlSec}:orbit`;
          const credential = crypto
            .createHmac("sha1", turnSecret)
            .update(username)
            .digest("base64");
          iceServers.push({
            urls: [
              `turn:${turnHost}:${turnPort}?transport=udp`,
              `turn:${turnHost}:${turnPort}?transport=tcp`,
            ],
            username,
            credential,
          });
        }
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { ok: true, iceServers, turnEnabled: Boolean(turnHost && turnSecret) });
        return;
      }

      // 3. Explore & Planets REST APIs
      if (pathname === "/api/explore" && req.method === "GET") {
        const q = parsedUrl.searchParams.get("q") || "";
        const category = parsedUrl.searchParams.get("category") || "";
        const limit = Number(parsedUrl.searchParams.get("limit") || 40);
        const [planets, liveCounts] = await Promise.all([
          postgres.listPublicPlanets({ q, category, limit }),
          redis.getActiveRoomCounts(),
        ]);
        const now = Date.now();
        const enriched = [];
        for (const p of planets) {
          const activeCount = liveCounts[p.slug] ?? rooms.get(p.slug)?.peers.size ?? 0;
          const isStaleEphemeral =
            p.lifecycle !== "persistent" &&
            activeCount === 0 &&
            now - (p.updatedAt || 0) > GRACE_MS;
          if (isStaleEphemeral) {
            void postgres.deletePlanet(p.slug).catch(() => {});
            sqliteWal.purgeRoom(p.slug);
            continue;
          }
          enriched.push({ ...p, activeCount });
        }
        sendJson(res, 200, { ok: true, planets: enriched, liveCounts });
        return;
      }

      if (pathname === "/api/planets" && req.method === "POST") {
        const rl = await redis.checkRateLimit(`planets:${getClientIp(req)}`, 30, 60);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED" });
          return;
        }
        const body = await readJsonBody(req, 64 * 1024);
        const slug = String(body.slug || "").trim().toLowerCase();
        if (!SLUG_RE.test(slug)) {
          const diag = createDiagnostic({
            code: "ORBIT_INVALID_PLANET_SLUG",
            severity: "warn",
            subsystem: "planets-api",
            sourceFile: "server/index.mjs",
            summary: "Invalid planet slug.",
            rootCause: "Slug must match ^[a-z0-9_-]{1,64}$.",
            remediation: ["Provide a lowercase alphanumeric slug (1-64 chars)."],
            traceId,
            statusCode: 400,
          });
          sendJson(res, 400, diag.toPublicJSON());
          return;
        }
        const existingHash = await postgres.getPlanetHostSecretHash(slug);
        const suppliedSecret = String(req.headers["x-orbit-host-secret"] || body.hostSecret || "").trim();
        if (!suppliedSecret) {
          sendJson(res, 400, { ok: false, code: "ORBIT_HOST_SECRET_REQUIRED", traceId });
          return;
        }
        if (existingHash && !timingSafeHexEqual(existingHash, hashSecret(suppliedSecret))) {
          sendJson(res, 403, { ok: false, code: "ORBIT_PLANET_FORBIDDEN", traceId });
          return;
        }
        const authedUser = await authController.getAuthenticatedUser(req).catch(() => null);
        const requestedOwner = typeof body.ownerHandle === "string" ? body.ownerHandle.trim() : "";
        const resolvedOwner =
          authedUser?.username ||
          (requestedOwner && !requestedOwner.includes("Orbit") ? requestedOwner : null);
        const saved = await postgres.upsertPlanet({
          ...body,
          slug,
          ownerHandle: resolvedOwner,
          hostSecretHash: existingHash || hashSecret(suppliedSecret),
        });
        if (saved.visibility === "public") {
          void rabbitmq.publishEvent("planet.publish", saved);
        }
        sendJson(res, 200, { ok: true, planet: saved });
        return;
      }

      const planetMatch = pathname.match(/^\/api\/planets\/([a-z0-9_-]{1,64})(?:\/(checkpoint|report|alive))?$/);
      if (planetMatch) {
        const slug = planetMatch[1];
        const action = planetMatch[2] || "";

        if (action === "alive" && req.method === "GET") {
          const activeRoom = rooms.get(slug);
          const liveCounts = await redis.getActiveRoomCounts();
          const activePeers = Math.max(activeRoom?.peers.size || 0, liveCounts[slug] || 0);
          const dbPlanet = await postgres.getPlanetBySlug(slug);
          const isDbAlive =
            Boolean(dbPlanet) &&
            (dbPlanet.lifecycle === "persistent" ||
              Date.now() - (dbPlanet.updatedAt || 0) <= GRACE_MS);
          const alive = Boolean(activeRoom) || activePeers > 0 || isDbAlive;
          sendJson(res, 200, {
            ok: true,
            alive,
            activePeers,
            lifecycle: dbPlanet?.lifecycle || (activeRoom ? "ephemeral" : "none"),
          });
          return;
        }

        if (!action && req.method === "GET") {
          const planet = await postgres.getPlanetBySlug(slug);
          if (!planet) {
            sendJson(res, 404, { ok: false, code: "ORBIT_PLANET_NOT_FOUND", traceId });
            return;
          }
          if (planet.visibility === "private" || planet.archived) {
            const existingHash = await postgres.getPlanetHostSecretHash(slug);
            const suppliedSecret = String(req.headers["x-orbit-host-secret"] || "");
            if (!existingHash || !timingSafeHexEqual(existingHash, hashSecret(suppliedSecret))) {
              sendJson(res, 403, { ok: false, code: "ORBIT_PLANET_PRIVATE", traceId });
              return;
            }
          }
          sendJson(res, 200, { ok: true, planet });
          return;
        }

        if (!action && req.method === "DELETE") {
          const existingHash = await postgres.getPlanetHostSecretHash(slug);
          const suppliedSecret = String(req.headers["x-orbit-host-secret"] || "");
          if (!existingHash || !timingSafeHexEqual(existingHash, hashSecret(suppliedSecret))) {
            sendJson(res, 403, { ok: false, code: "ORBIT_PLANET_FORBIDDEN", traceId });
            return;
          }
          await postgres.deletePlanet(slug);
          sqliteWal.purgeRoom(slug);
          sendJson(res, 200, { ok: true });
          return;
        }

        if (action === "checkpoint" && req.method === "POST") {
          const existingHash = await postgres.getPlanetHostSecretHash(slug);
          const suppliedSecret = String(req.headers["x-orbit-host-secret"] || "");
          if (!existingHash || !timingSafeHexEqual(existingHash, hashSecret(suppliedSecret))) {
            sendJson(res, 403, { ok: false, code: "ORBIT_PLANET_FORBIDDEN", traceId });
            return;
          }
          const body = await readJsonBody(req, 512 * 1024);
          const room = rooms.get(slug);
          const updates =
            typeof body.update === "string" && body.update
              ? [body.update]
              : room?.updates || sqliteWal.loadRoomDeltas(slug);
          await rabbitmq.publishEvent("planet.checkpoint", {
            slug,
            version: Math.floor(Date.now() / 1000),
            updates,
          });
          sendJson(res, 202, { ok: true, queued: true, traceId });
          return;
        }

        if (action === "report" && req.method === "POST") {
          const rl = await redis.checkRateLimit(`report:${getClientIp(req)}`, 10, 60);
          if (!rl.allowed) {
            sendJson(res, 429, { ok: false, code: "ORBIT_RATE_LIMITED" });
            return;
          }
          const body = await readJsonBody(req, 16 * 1024);
          await postgres.createReport({
            slug,
            category: body.category || "other",
            notes: body.notes || "",
          });
          sendJson(res, 201, { ok: true, traceId });
          return;
        }
      }

      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { ok: false, code: "ORBIT_API_NOT_FOUND", traceId });
        return;
      }

      // 4. Static Assets & SPA Fallback
      if (req.method === "GET" || req.method === "HEAD") {
        serveStatic(req, res, pathname);
        return;
      }

      res.statusCode = 405;
      res.end("Method Not Allowed");
    } catch (err) {
      if (err && typeof err === "object" && typeof err.toPublicJSON === "function") {
        const statusCode =
          typeof err.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600
            ? err.statusCode
            : 400;
        obs.recordDiagnostic(err);
        if (!res.headersSent) {
          sendJson(res, statusCode, err.toPublicJSON());
        } else {
          res.end();
        }
        return;
      }
      const diag = obs.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_HTTP_HANDLER_ERR",
          severity: "error",
          subsystem: "http",
          sourceFile: "server/index.mjs",
          summary: "Unhandled HTTP request error.",
          rootCause: err instanceof Error ? err.message : "Unknown HTTP error",
          remediation: ["Inspect /api/diagnostics using this traceId for request context."],
          context: { method: req.method, pathname },
          traceId,
          statusCode: 500,
        })
      );
      if (!res.headersSent) {
        sendJson(res, 500, diag.toPublicJSON());
      } else {
        res.end();
      }
    }
  });

  // Integrated WebSocket Server at /ws (and / for backward compatibility)
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  server.on("upgrade", (req, socket, head) => {
    let parsed;
    try {
      parsed = new URL(req.url || "/", "http://orbit.local");
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    if (parsed.pathname !== "/ws" && parsed.pathname !== "/") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!isOriginAllowed(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const ip = getClientIp(req);
    const currentCount = ipWsCounts.get(ip) || 0;
    if (currentCount >= MAX_WS_PER_IP) {
      socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, ip);
    });
  });

  wss.on("connection", async (ws, req, ip) => {
    obs.counters.wsConnections += 1;
    ipWsCounts.set(ip, (ipWsCounts.get(ip) || 0) + 1);
    let ipReleased = false;
    const releaseIp = () => {
      if (ipReleased) return;
      ipReleased = true;
      const nextCount = Math.max(0, (ipWsCounts.get(ip) || 1) - 1);
      if (nextCount === 0) ipWsCounts.delete(ip);
      else ipWsCounts.set(ip, nextCount);
    };
    ws.once("close", releaseIp);

    let slug = "";
    let peerId = "";
    try {
      const parsed = new URL(req.url || "/", "http://orbit.local");
      slug = (parsed.searchParams.get("room") || "").trim().toLowerCase();
      peerId = (parsed.searchParams.get("peer") || "").trim();
    } catch {
      ws.close(1008, "Invalid connection URL");
      return;
    }

    if (!SLUG_RE.test(slug) || !PEER_RE.test(peerId)) {
      ws.close(1008, "Invalid room or peer parameter");
      return;
    }

    if (!rooms.has(slug) && rooms.size >= MAX_ACTIVE_ROOMS) {
      ws.close(1013, "Server room capacity reached");
      return;
    }

    const room = await getOrCreateRoom(slug);
    const storedHash = await postgres.getPlanetHostSecretHash(slug);
    if (ws.readyState !== 1) return;

    if (room.peers.has(peerId)) {
      ws.close(1008, "Peer ID already active in room");
      return;
    }

    // Only grant Captain automatically when no stored hostSecret exists AND room has no Captain
    let isCaptain = !storedHash && !room.captainPeerId;
    if (isCaptain) {
      room.captainPeerId = peerId;
    }

    room.peers.set(peerId, { ws, meta: { peerId }, isCaptain });
    void redis.setPeerPresence(slug, peerId);

    const peerSnapshot = [];
    for (const [id, entry] of room.peers.entries()) {
      if (id !== peerId) peerSnapshot.push({ peerId: id, meta: entry.meta });
    }

    sendWsJson(ws, {
      type: "yjs-sync-res",
      updates: room.updates,
      peers: peerSnapshot,
      captainPeerId: room.captainPeerId,
    });

    broadcastRoom(room, peerId, { type: "peer-joined", peerId });

    let msgWindowStart = Date.now();
    let msgWindowCount = 0;
    let lastSyncReqAt = 0;

    ws.on("message", (raw) => {
      obs.counters.wsMessages += 1;
      const now = Date.now();
      if (now - msgWindowStart >= 1000) {
        msgWindowStart = now;
        msgWindowCount = 0;
      }
      msgWindowCount += 1;
      if (msgWindowCount > MAX_WS_MSGS_PER_SEC) {
        sendWsJson(ws, {
          type: "error",
          code: "ORBIT_WS_RATE_LIMITED",
          summary: "WebSocket message rate limit exceeded.",
        });
        return;
      }

      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== "string") return;

      switch (msg.type) {
        case "auth": {
          const token = typeof msg.hostToken === "string" ? msg.hostToken.trim() : "";
          if (storedHash && token && timingSafeHexEqual(storedHash, hashSecret(token))) {
            isCaptain = true;
            room.captainPeerId = peerId;
            const entry = room.peers.get(peerId);
            if (entry) entry.isCaptain = true;
            sendWsJson(ws, { type: "auth-ok", captainPeerId: peerId });
          }
          break;
        }
        case "ping": {
          sendWsJson(ws, { type: "pong", ts: msg.ts || Date.now() });
          void redis.setPeerPresence(slug, peerId);
          break;
        }
        case "yjs-update": {
          if (!isValidYjsUpdateBase64(msg.update)) {
            sendWsJson(ws, {
              type: "error",
              code: "ORBIT_WS_INVALID_YJS",
              summary: "Rejected malformed Yjs update payload.",
            });
            return;
          }
          const currentBytes = room.updates.reduce((acc, u) => acc + u.length, 0);
          if (currentBytes + msg.update.length > MAX_ROOM_TOTAL_BYTES) {
            compactRoomInMemory(room);
          }
          room.updates.push(msg.update);
          room.dirtyCount += 1;
          sqliteWal.appendDelta(slug, msg.update);
          if (room.updates.length >= COMPACT_THRESHOLD) {
            compactRoomInMemory(room);
          } else if (room.updates.length > MAX_ROOM_UPDATES) {
            room.updates.splice(0, room.updates.length - MAX_ROOM_UPDATES);
          }
          broadcastRoom(room, peerId, {
            type: "yjs-update",
            from: peerId,
            update: msg.update,
          });
          void redis.publish(`planet:${slug}:deltas`, { from: peerId, update: msg.update });
          if (room.dirtyCount >= 40) {
            room.dirtyCount = 0;
            void rabbitmq.publishEvent("planet.checkpoint", {
              slug,
              version: Math.floor(Date.now() / 1000),
              updates: room.updates,
            });
          }
          break;
        }
        case "yjs-sync-req": {
          if (now - lastSyncReqAt < SYNC_REQ_COOLDOWN_MS) return;
          lastSyncReqAt = now;
          sendWsJson(ws, {
            type: "yjs-sync-res",
            updates: room.updates,
            peers: Array.from(room.peers.entries())
              .filter(([id]) => id !== peerId)
              .map(([id, entry]) => ({ peerId: id, meta: entry.meta })),
            captainPeerId: room.captainPeerId,
          });
          break;
        }
        case "awareness": {
          const entry = room.peers.get(peerId);
          if (entry && msg.meta && typeof msg.meta === "object") {
            entry.meta = { ...msg.meta, peerId };
          }
          void redis.setPeerPresence(slug, peerId);
          broadcastRoom(room, peerId, { type: "awareness", peerId, meta: msg.meta });
          break;
        }
        case "rtc-offer":
        case "rtc-answer":
        case "rtc-ice": {
          const target = typeof msg.to === "string" ? room.peers.get(msg.to) : null;
          if (target) {
            sendWsJson(target.ws, { type: msg.type, from: peerId, payload: msg.payload });
          }
          break;
        }
        case "room-revoke":
        case "room-lock":
        case "crew-kick":
        case "crew-mute": {
          if (!isCaptain) {
            obs.recordDiagnostic(
              createDiagnostic({
                code: "ORBIT_WS_CAPTAIN_DENIED",
                severity: "warn",
                subsystem: "ws-relay",
                sourceFile: "server/index.mjs",
                summary: `Rejected unauthorized ${msg.type} from non-captain peer.`,
                rootCause: "Peer attempted a Captain-only control command without Captain role.",
                remediation: ["Only the room Captain can issue kick/mute/lock/revoke commands."],
                context: { slug, peerId, command: msg.type },
              })
            );
            sendWsJson(ws, {
              type: "error",
              code: "ORBIT_WS_CAPTAIN_DENIED",
              summary: "Only the Planet Captain can perform this action.",
            });
            return;
          }
          broadcastRoom(room, peerId, { type: msg.type, from: peerId, payload: msg.payload });
          void redis.publish(`planet:${slug}:control`, {
            type: msg.type,
            from: peerId,
            payload: msg.payload,
          });
          break;
        }
        default:
          break;
      }
    });

    ws.on("close", () => {
      releaseIp();
      room.peers.delete(peerId);
      if (isCaptain && room.captainPeerId === peerId) {
        room.captainPeerId = null;
      }
      void redis.removePeerPresence(slug, peerId);
      broadcastRoom(room, peerId, { type: "peer-left", peerId });

      if (room.peers.size === 0) {
        if (room.dirtyCount > 0) {
          compactRoomInMemory(room);
          void postgres.getPlanetBySlug(slug).then((p) => {
            if (p && p.lifecycle === "persistent") {
              void rabbitmq.publishEvent("planet.checkpoint", {
                slug,
                version: Math.floor(Date.now() / 1000),
                updates: room.updates,
              });
            }
          }).catch(() => {});
        }
        room.timer = setTimeout(async () => {
          if (room.peers.size === 0) {
            try {
              await room.unsubDelta?.();
              await room.unsubControl?.();
            } catch {
              // ignore
            }
            rooms.delete(slug);
            try {
              const p = await postgres.getPlanetBySlug(slug);
              if (!p || p.lifecycle !== "persistent") {
                sqliteWal.purgeRoom(slug);
                if (p) await postgres.deletePlanet(slug);
                obs.logEvent("info", "room.ephemeral.purged", { slug, graceMs: GRACE_MS });
              }
            } catch {
              // ignore cleanup errors
            }
          }
        }, GRACE_MS);
      }
    });
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  obs.logEvent("info", "orbit.server.listening", {
    host,
    port,
    dependencies: {
      postgres: postgres.mode,
      redis: redis.mode,
      rabbitmq: rabbitmq.mode,
      sqliteWal: sqliteWal.mode,
      s3: s3.mode,
      gemini: getServerGeminiKey() ? "live" : "unconfigured",
    },
  });

  async function shutdown() {
    obs.logEvent("info", "orbit.server.shutdown", {});
    wss.close();
    server.close();
    await Promise.allSettled([redis.close(), rabbitmq.close(), postgres.close()]);
    sqliteWal.close();
  }

  return { server, wss, obs, shutdown, port, host };
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith("index.mjs") || process.argv[1].endsWith("server"));

if (isDirectRun) {
  startOrbitServer().catch((err) => {
    console.error("[orbit-server] fatal startup error:", err);
    process.exit(1);
  });
}
