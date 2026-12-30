import crypto from "node:crypto";
import os from "node:os";

const SECRET_KEY_RE =
  /(api[_-]?key|secret|token|pass(word|code)?|auth(orization)?|cookie|credential|private[_-]?key|session[_-]?id)/i;
const SECRET_VALUE_RE =
  /(^(AIza|AQ\.|sk-|AKIA|ASIA|ghp_|gho_|glpat-|xox[baprs]-|Bearer\s+))|([?&](key|token|secret|password|passcode)=[^&\s]+)/i;

const MAX_DIAGNOSTICS = 250;
const MAX_BREADCRUMBS = 200;
const MAX_LATENCY_SAMPLES = 200;

export function createTraceId() {
  return `orb_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

export function scrubSecrets(value, depth = 0) {
  if (depth > 6) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (SECRET_VALUE_RE.test(value)) return "[REDACTED]";
    if (value.length > 1200) return `${value.slice(0, 1200)}…[truncated]`;
    return value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => scrubSecrets(item, depth + 1));
  }
  const out = {};
  const entries = Object.entries(value).slice(0, 50);
  for (const [k, v] of entries) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = scrubSecrets(v, depth + 1);
    }
  }
  return out;
}

export class OrbitDiagnosticError extends Error {
  constructor({
    code = "ORBIT_INTERNAL_ERROR",
    severity = "error",
    subsystem = "server",
    sourceFile = "server/index.mjs",
    summary = "Unexpected server error",
    rootCause = "An unhandled exception occurred.",
    remediation = [],
    context = {},
    traceId = createTraceId(),
    statusCode = 500,
    cause = undefined,
  } = {}) {
    super(summary, cause ? { cause } : undefined);
    this.name = "OrbitDiagnosticError";
    this.code = code;
    this.severity = severity;
    this.subsystem = subsystem;
    this.sourceFile = sourceFile;
    this.summary = String(scrubSecrets(summary));
    this.rootCause = String(scrubSecrets(rootCause));
    this.remediation = Array.isArray(remediation) ? remediation : [String(remediation)];
    this.context = scrubSecrets(context);
    this.traceId = traceId;
    this.statusCode = statusCode;
    this.timestamp = new Date().toISOString();
  }

  toPublicJSON() {
    const isProd = process.env.NODE_ENV === "production";
    return {
      ok: false,
      traceId: this.traceId,
      timestamp: this.timestamp,
      code: this.code,
      severity: this.severity,
      subsystem: this.subsystem,
      summary: this.summary,
      rootCause: isProd && this.statusCode >= 500
        ? "Internal error captured. Inspect /api/diagnostics with traceId for rootCause."
        : this.rootCause,
      remediation: this.remediation,
    };
  }

  toAgentJSON() {
    return {
      ...this.toPublicJSON(),
      sourceFile: this.sourceFile,
      context: this.context,
    };
  }
}

export function createDiagnostic(opts) {
  return new OrbitDiagnosticError(opts);
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

export class OrbitObservability {
  constructor({ service = "orbit-server", version = "1.0.0" } = {}) {
    this.service = service;
    this.version = version;
    this.startedAt = Date.now();
    this.podId = process.env.ORBIT_POD_ID || `${os.hostname()}-${process.pid}`;
    this.diagnostics = [];
    this.breadcrumbs = [];
    this.latencies = new Map();
    this.counters = {
      httpRequests: 0,
      httpErrors: 0,
      wsConnections: 0,
      wsMessages: 0,
      aiRequests: 0,
      aiErrors: 0,
      clientDiagnostics: 0,
    };
    this._hooksInstalled = false;
  }

  installProcessHooks() {
    if (this._hooksInstalled) return;
    this._hooksInstalled = true;

    process.on("uncaughtException", (err) => {
      this.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_UNCAUGHT_EXCEPTION",
          severity: "fatal",
          subsystem: "runtime",
          sourceFile: "server/index.mjs",
          summary: err?.message || "Uncaught exception",
          rootCause: "An asynchronous or synchronous throw escaped all try/catch boundaries.",
          remediation: [
            "Inspect the stack trace in /api/diagnostics and wrap the throwing handler.",
            "Check recent breadcrumbs preceding this timestamp to reproduce.",
          ],
          context: { name: err?.name, stack: String(err?.stack || "").slice(0, 1000) },
        })
      );
    });

    process.on("unhandledRejection", (reason) => {
      const msg = reason instanceof Error ? reason.message : String(reason);
      this.recordDiagnostic(
        createDiagnostic({
          code: "ORBIT_UNHANDLED_REJECTION",
          severity: "error",
          subsystem: "runtime",
          sourceFile: "server/index.mjs",
          summary: msg || "Unhandled promise rejection",
          rootCause: "A promise rejected without a .catch() handler or try/catch await.",
          remediation: [
            "Trace the rejected promise in context.stack and add error handling.",
            "Ensure background service calls (Redis/RabbitMQ/Postgres/S3) handle offline fallback.",
          ],
          context: {
            stack: reason instanceof Error ? String(reason.stack || "").slice(0, 1000) : msg,
          },
        })
      );
    });
  }

  logEvent(level, event, data = {}) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      service: this.service,
      podId: this.podId,
      event,
      ...scrubSecrets(data),
    };
    const line = JSON.stringify(entry);
    if (level === "error" || level === "fatal") {
      process.stderr.write(`${line}\n`);
    } else if (process.env.ORBIT_LOG_LEVEL !== "silent") {
      process.stdout.write(`${line}\n`);
    }
    this.recordBreadcrumb({ level, event, data: scrubSecrets(data) });
  }

  recordBreadcrumb({ level = "info", event, data = {} }) {
    this.breadcrumbs.push({
      ts: new Date().toISOString(),
      level,
      event,
      data,
    });
    if (this.breadcrumbs.length > MAX_BREADCRUMBS) {
      this.breadcrumbs.splice(0, this.breadcrumbs.length - MAX_BREADCRUMBS);
    }
  }

  recordDiagnostic(diagOrOpts) {
    const diag =
      diagOrOpts instanceof OrbitDiagnosticError ? diagOrOpts : createDiagnostic(diagOrOpts);
    const serialized = diag.toAgentJSON();
    this.diagnostics.push(serialized);
    if (this.diagnostics.length > MAX_DIAGNOSTICS) {
      this.diagnostics.splice(0, this.diagnostics.length - MAX_DIAGNOSTICS);
    }
    this.logEvent(diag.severity === "warn" ? "warn" : "error", diag.code, {
      traceId: diag.traceId,
      subsystem: diag.subsystem,
      sourceFile: diag.sourceFile,
      summary: diag.summary,
      rootCause: diag.rootCause,
      remediation: diag.remediation,
      context: diag.context,
    });
    return diag;
  }

  recordClientDiagnostic(payload, traceId) {
    this.counters.clientDiagnostics += 1;
    const clean = scrubSecrets(payload || {});
    const record = {
      traceId: typeof clean.traceId === "string" && clean.traceId ? clean.traceId : traceId,
      timestamp: new Date().toISOString(),
      code: typeof clean.code === "string" ? clean.code.slice(0, 64) : "ORBIT_CLIENT_ERROR",
      severity: clean.severity === "warn" || clean.severity === "fatal" ? clean.severity : "error",
      subsystem: typeof clean.subsystem === "string" ? clean.subsystem.slice(0, 48) : "client",
      sourceFile: typeof clean.sourceFile === "string" ? clean.sourceFile.slice(0, 120) : "browser",
      summary: typeof clean.summary === "string" ? clean.summary.slice(0, 300) : "Client error",
      rootCause:
        typeof clean.rootCause === "string"
          ? clean.rootCause.slice(0, 500)
          : "Uncaught client-side exception.",
      remediation: Array.isArray(clean.remediation)
        ? clean.remediation.slice(0, 5).map((r) => String(r).slice(0, 240))
        : ["Inspect client stack and window.__ORBIT_DIAGNOSTICS__.getReport()."],
      context: clean.context && typeof clean.context === "object" ? clean.context : {},
    };
    this.diagnostics.push(record);
    if (this.diagnostics.length > MAX_DIAGNOSTICS) {
      this.diagnostics.splice(0, this.diagnostics.length - MAX_DIAGNOSTICS);
    }
    return record;
  }

  recordLatency(subsystem, durationMs) {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    let list = this.latencies.get(subsystem);
    if (!list) {
      list = [];
      this.latencies.set(subsystem, list);
    }
    list.push(durationMs);
    if (list.length > MAX_LATENCY_SAMPLES) {
      list.splice(0, list.length - MAX_LATENCY_SAMPLES);
    }
  }

  getLatencySummary() {
    const out = {};
    for (const [sub, samples] of this.latencies.entries()) {
      const sorted = [...samples].sort((a, b) => a - b);
      out[sub] = {
        count: sorted.length,
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        maxMs: Number((sorted[sorted.length - 1] || 0).toFixed(2)),
      };
    }
    return out;
  }

  async buildHealthPayload(registry = {}) {
    const checks = {};
    const entries = Object.entries(registry);
    await Promise.all(
      entries.map(async ([name, svc]) => {
        if (!svc || typeof svc.healthCheck !== "function") {
          checks[name] = { status: "unknown", mode: "unknown", latencyMs: 0 };
          return;
        }
        const t0 = performance.now();
        try {
          const result = await svc.healthCheck();
          const latencyMs = Number((performance.now() - t0).toFixed(2));
          this.recordLatency(name, latencyMs);
          checks[name] = {
            status: result?.status || "ok",
            mode: result?.mode || "live",
            latencyMs,
            ...(result?.details ? { details: scrubSecrets(result.details) } : {}),
          };
        } catch (err) {
          const latencyMs = Number((performance.now() - t0).toFixed(2));
          checks[name] = {
            status: "degraded",
            mode: "error",
            latencyMs,
            summary: err instanceof Error ? err.message : "Health check failed",
          };
        }
      })
    );

    const anyDegraded = Object.values(checks).some((c) => c.status === "degraded");
    const mem = process.memoryUsage();
    return {
      ok: !anyDegraded,
      status: anyDegraded ? "degraded" : "healthy",
      service: this.service,
      version: this.version,
      podId: this.podId,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      timestamp: new Date().toISOString(),
      memoryMb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      },
      dependencies: checks,
    };
  }

  async buildAiDiagnosticsReport(registry = {}, runtimeStats = {}) {
    const health = await this.buildHealthPayload(registry);
    return {
      schema: "orbit.ai-diagnostics.v1",
      generatedAt: new Date().toISOString(),
      instructionsForAiAgent:
        "Each item in recentDiagnostics includes sourceFile, rootCause, and remediation steps. Correlate traceId across client window.__ORBIT_DIAGNOSTICS__ and server breadcrumbs.",
      health,
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        envMode: process.env.NODE_ENV || "development",
        configuredServices: {
          postgres: Boolean(process.env.DATABASE_URL),
          redis: Boolean(process.env.REDIS_URL),
          rabbitmq: Boolean(process.env.RABBITMQ_URL),
          s3: Boolean(process.env.S3_BUCKET),
          gemini: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
          sqliteWal: true,
        },
        ...scrubSecrets(runtimeStats),
      },
      counters: { ...this.counters },
      latencyPercentiles: this.getLatencySummary(),
      recentDiagnostics: this.diagnostics.slice(-50).reverse(),
      recentBreadcrumbs: this.breadcrumbs.slice(-60).reverse(),
    };
  }
}

export function isDiagnosticsAuthorized(req) {
  const configuredToken = (process.env.ORBIT_DIAGNOSTICS_TOKEN || "").trim();
  const providedHeader = String(req.headers["x-orbit-diagnostics-token"] || "").trim();
  const authHeader = String(req.headers.authorization || "").trim();
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const candidate = providedHeader || bearer;

  if (configuredToken) {
    if (!candidate) return false;
    const a = Buffer.from(configuredToken, "utf8");
    const b = Buffer.from(candidate, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  // When no token is configured, NEVER allow in production; allow loopback only in dev.
  if (process.env.NODE_ENV === "production") return false;
  const remote = req.socket?.remoteAddress || "";
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}
