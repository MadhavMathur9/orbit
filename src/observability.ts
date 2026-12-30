export interface OrbitClientDiagnostic {
  traceId: string;
  timestamp: string;
  severity: "warn" | "error" | "fatal";
  code: string;
  subsystem: string;
  sourceFile: string;
  summary: string;
  rootCause: string;
  remediation: string[];
  context?: Record<string, unknown>;
}

export interface OrbitPerfMetrics {
  ttfbMs: number | null;
  fcpMs: number | null;
  wasmBootMs: number | null;
  workspaceMountMs: number | null;
  wsConnectMs: number | null;
  wsRttMs: number | null;
  aiTtftMs: number | null;
}

interface Breadcrumb {
  ts: string;
  type: string;
  detail: string;
}

const MAX_ERRORS = 50;
const MAX_BREADCRUMBS = 60;
const SECRET_RE =
  /((AIza|AQ\.|sk-|AKIA|ghp_|Bearer\s+)[A-Za-z0-9._-]+)|([?&](hostToken|invite|token|secret|password|passcode)=[^&\s]+)/gi;
const SECRET_KEY_RE = /(secret|token|pass(word|code)?|key|auth|cookie|invite)/i;

function scrubText(val: unknown): string {
  return String(val ?? "").replace(SECRET_RE, "[REDACTED]").slice(0, 600);
}

function scrubContext(obj: unknown, depth = 0): unknown {
  if (depth > 4 || obj === null || obj === undefined) return obj;
  if (typeof obj === "string") return scrubText(obj);
  if (typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.slice(0, 20).map((v) => scrubContext(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>).slice(0, 30)) {
    out[k] = SECRET_KEY_RE.test(k) ? "[REDACTED]" : scrubContext(v, depth + 1);
  }
  return out;
}

export function createClientTraceId(): string {
  return `orb_c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const errors: OrbitClientDiagnostic[] = [];
const breadcrumbs: Breadcrumb[] = [];
const perf: OrbitPerfMetrics = {
  ttfbMs: null,
  fcpMs: null,
  wasmBootMs: null,
  workspaceMountMs: null,
  wsConnectMs: null,
  wsRttMs: null,
  aiTtftMs: null,
};

let initialized = false;

export function recordPerfMetric<K extends keyof OrbitPerfMetrics>(
  key: K,
  valueMs: number
): void {
  if (!Number.isFinite(valueMs) || valueMs < 0) return;
  perf[key] = Number(valueMs.toFixed(1));
}

export function recordBreadcrumb(type: string, detail: string): void {
  breadcrumbs.push({
    ts: new Date().toISOString(),
    type: type.slice(0, 32),
    detail: scrubText(detail).slice(0, 200),
  });
  if (breadcrumbs.length > MAX_BREADCRUMBS) {
    breadcrumbs.splice(0, breadcrumbs.length - MAX_BREADCRUMBS);
  }
}

export function recordClientDiagnostic(
  input: Partial<OrbitClientDiagnostic> & { code: string; summary: string },
  sendBeacon = false
): OrbitClientDiagnostic {
  const entry: OrbitClientDiagnostic = {
    traceId: input.traceId || createClientTraceId(),
    timestamp: new Date().toISOString(),
    severity: input.severity || "error",
    code: input.code,
    subsystem: input.subsystem || "client",
    sourceFile: scrubText(input.sourceFile || "src/main.ts").slice(0, 140),
    summary: scrubText(input.summary),
    rootCause: scrubText(input.rootCause || input.summary),
    remediation: (input.remediation || [
      "Open DevTools console and run window.__ORBIT_DIAGNOSTICS__.getReport().",
    ]).map((r) => scrubText(r)),
    context: input.context ? (scrubContext(input.context) as Record<string, unknown>) : undefined,
  };

  errors.push(entry);
  if (errors.length > MAX_ERRORS) {
    errors.splice(0, errors.length - MAX_ERRORS);
  }
  recordBreadcrumb("diagnostic", `${entry.code}: ${entry.summary}`);

  if (sendBeacon && typeof navigator !== "undefined" && typeof fetch === "function") {
    try {
      const payload = JSON.stringify(entry);
      if (navigator.sendBeacon) {
        navigator.sendBeacon(
          "/api/diagnostics/client",
          new Blob([payload], { type: "application/json" })
        );
      } else {
        void fetch("/api/diagnostics/client", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      }
    } catch {
      // never throw inside diagnostic reporter
    }
  }
  return entry;
}

export function buildClientAiReport(): Record<string, unknown> {
  return {
    schema: "orbit.client-diagnostics.v1",
    generatedAt: new Date().toISOString(),
    url: typeof window !== "undefined" ? window.location.pathname : "/",
    theme: typeof document !== "undefined" ? document.documentElement.dataset.theme : "dark",
    online: typeof navigator !== "undefined" ? navigator.onLine : true,
    perf: { ...perf },
    recentErrors: errors.slice(-25).reverse(),
    recentBreadcrumbs: breadcrumbs.slice(-30).reverse(),
  };
}

export async function copyDiagnosticsForAI(): Promise<boolean> {
  const text = JSON.stringify(buildClientAiReport(), null, 2);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function initClientObservability(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  try {
    const navEntries = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (navEntries[0]) {
      const ttfb = navEntries[0].responseStart - navEntries[0].requestStart;
      if (ttfb >= 0) recordPerfMetric("ttfbMs", ttfb);
    }
    if (typeof PerformanceObserver !== "undefined") {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === "first-contentful-paint") {
            recordPerfMetric("fcpMs", entry.startTime);
            po.disconnect();
          }
        }
      });
      po.observe({ type: "paint", buffered: true });
    }
  } catch {
    // ignore unsupported perf observer
  }

  window.addEventListener("error", (event) => {
    recordClientDiagnostic(
      {
        code: "ORBIT_WINDOW_ERROR",
        severity: "error",
        subsystem: "browser-runtime",
        sourceFile: event.filename || "unknown",
        summary: event.message || "Unhandled browser error",
        rootCause: event.error instanceof Error ? event.error.stack || event.error.message : event.message,
        remediation: [
          "Inspect sourceFile and line/col in context, or correlate traceId with server /api/diagnostics.",
        ],
        context: { lineno: event.lineno, colno: event.colno },
      },
      true
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : String(reason || "Unhandled promise rejection");
    recordClientDiagnostic(
      {
        code: "ORBIT_UNHANDLED_REJECTION",
        severity: "error",
        subsystem: "browser-runtime",
        sourceFile: "browser-promise",
        summary: msg,
        rootCause: reason instanceof Error ? reason.stack || msg : msg,
        remediation: ["Add .catch() or try/catch around the failing async call."],
      },
      true
    );
  });

  (window as unknown as Record<string, unknown>).__ORBIT_DIAGNOSTICS__ = {
    getReport: buildClientAiReport,
    getErrors: () => [...errors],
    getPerf: () => ({ ...perf }),
    copyForAI: copyDiagnosticsForAI,
    recordError: recordClientDiagnostic,
    recordBreadcrumb,
    reset: () => {
      errors.length = 0;
      breadcrumbs.length = 0;
    },
  };
}
