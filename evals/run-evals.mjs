import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import WebSocket from "ws";
import * as Y from "yjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const REPORTS_DIR = path.join(__dirname, "reports");
const REPORT_PATH = path.join(REPORTS_DIR, "latest-scorecard.json");

const EVAL_DIAG_TOKEN = "eval-secret-token-12345";
const EVAL_ENC_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

// Configure isolated eval environment before booting server/services
process.env.ORBIT_DIAGNOSTICS_TOKEN = EVAL_DIAG_TOKEN;
process.env.ORBIT_ENCRYPTION_KEY = EVAL_ENC_KEY;
process.env.ORBIT_LOG_LEVEL = "silent";
const evalTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-eval-"));
process.env.SQLITE_WAL_PATH = path.join(evalTmpDir, "server-wal.sqlite");

const { startOrbitServer } = await import("../server/index.mjs");
const { createS3Service } = await import("../server/services/s3.mjs");
const { createSqliteWalService } = await import("../server/services/sqlite-wal.mjs");

// ---------------------------------------------------------------------------
// Helpers: Raw HTTP (preserves exact path, headers, compression, TTFB)
// ---------------------------------------------------------------------------
function rawHttpRequest(port, reqPath, opts = {}) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    let ttfbMs = 0;
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: opts.method || "GET",
        headers: opts.headers || {},
      },
      (res) => {
        ttfbMs = performance.now() - t0;
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const rawBuf = Buffer.concat(chunks);
          let bodyBuf = rawBuf;
          const enc = String(res.headers["content-encoding"] || "").toLowerCase();
          try {
            if (enc === "br") bodyBuf = zlib.brotliDecompressSync(rawBuf);
            else if (enc === "gzip") bodyBuf = zlib.gunzipSync(rawBuf);
          } catch {
            // keep rawBuf if decompression fails
          }
          const text = bodyBuf.toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            rawBytes: rawBuf.length,
            bodyBuf,
            text,
            json,
            ttfbMs: Number(ttfbMs.toFixed(2)),
          });
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(8000, () => {
      req.destroy(new Error(`HTTP timeout on ${opts.method || "GET"} ${reqPath}`));
    });
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

function connectWs(port, wsPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, { headers });
    // Buffer incoming parsed messages immediately so frames sent on connect (yjs-sync-res) are never missed
    ws._evalQueue = [];
    ws._evalWaiters = [];
    ws.on("message", (raw) => {
      let parsed;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        return;
      }
      for (let i = 0; i < ws._evalWaiters.length; i++) {
        const w = ws._evalWaiters[i];
        if (w.predicate(parsed)) {
          ws._evalWaiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(parsed);
          return;
        }
      }
      ws._evalQueue.push(parsed);
    });

    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS connect timeout: ${wsPath}`));
    }, 5000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      const err = new Error(`Unexpected WS HTTP status ${res.statusCode}`);
      err.statusCode = res.statusCode;
      reject(err);
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForWsMessage(ws, predicate, timeoutMs = 2000, label = "expected message") {
  for (let i = 0; i < ws._evalQueue.length; i++) {
    if (predicate(ws._evalQueue[i])) {
      return Promise.resolve(ws._evalQueue.splice(i, 1)[0]);
    }
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      predicate,
      resolve,
      timer: null,
    };
    waiter.timer = setTimeout(() => {
      const idx = ws._evalWaiters.indexOf(waiter);
      if (idx >= 0) ws._evalWaiters.splice(idx, 1);
      reject(new Error(`WS message timeout waiting for ${label} (${timeoutMs}ms)`));
    }, timeoutMs);
    ws._evalWaiters.push(waiter);
  });
}

function waitForWsClose(ws, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 1006, reason: "" });
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error(`WS close timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    ws.once("close", (code, reasonBuf) => {
      clearTimeout(timer);
      resolve({ code, reason: reasonBuf ? reasonBuf.toString("utf8") : "" });
    });
  });
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Suite Runner Infrastructure
// ---------------------------------------------------------------------------
class SuiteCollector {
  constructor(id, name, maxPoints) {
    this.id = id;
    this.name = name;
    this.maxPoints = maxPoints;
    this.checks = [];
  }

  async check(name, weight, fn) {
    const t0 = performance.now();
    try {
      const detail = await fn();
      this.checks.push({
        name,
        weight,
        earned: weight,
        passed: true,
        detail: typeof detail === "string" ? detail : "OK",
        durationMs: Number((performance.now() - t0).toFixed(1)),
      });
    } catch (err) {
      this.checks.push({
        name,
        weight,
        earned: 0,
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
        durationMs: Number((performance.now() - t0).toFixed(1)),
      });
    }
  }

  summary() {
    const earned = this.checks.reduce((s, c) => s + c.earned, 0);
    const totalWeight = this.checks.reduce((s, c) => s + c.weight, 0);
    const failed = this.checks.filter((c) => !c.passed).length;
    return {
      id: this.id,
      name: this.name,
      earned,
      maxPoints: this.maxPoints,
      totalWeight,
      passedCount: this.checks.length - failed,
      failedCount: failed,
      checks: this.checks,
    };
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// ---------------------------------------------------------------------------
// Main Eval Execution
// ---------------------------------------------------------------------------
async function runAllEvals() {
  const startedAt = new Date().toISOString();
  const orbit = await startOrbitServer({ port: 0, host: "127.0.0.1" });
  const port = orbit.server.address().port;
  const suites = [];

  try {
    // =========================================================================
    // SUITE 1: Performance & Bundle Budgets (20 pts)
    // =========================================================================
    const perf = new SuiteCollector("performance", "Performance & Bundle Budgets", 20);
    const indexHtmlPath = path.join(DIST_DIR, "index.html");
    const indexHtml = fs.existsSync(indexHtmlPath)
      ? fs.readFileSync(indexHtmlPath, "utf8")
      : "";

    await perf.check("Landing GET / TTFB < 50ms & br/gzip compression", 5, async () => {
      // Prime once to populate static cache, then measure 3 requests
      await rawHttpRequest(port, "/", { headers: { "Accept-Encoding": "br, gzip" } });
      const samples = [];
      let lastRes = null;
      for (let i = 0; i < 3; i++) {
        lastRes = await rawHttpRequest(port, "/", {
          headers: { "Accept-Encoding": "br, gzip" },
        });
        samples.push(lastRes.ttfbMs);
      }
      samples.sort((a, b) => a - b);
      const medianMs = samples[1];
      const enc = String(lastRes.headers["content-encoding"] || "").toLowerCase();
      assert(lastRes.status === 200, `Expected 200, got ${lastRes.status}`);
      assert(
        enc === "br" || enc === "gzip",
        `Expected Content-Encoding br or gzip, got "${enc || "none"}"`
      );
      assert(medianMs < 50, `Median TTFB ${medianMs}ms exceeded 50ms budget`);
      return `median TTFB=${medianMs}ms, Content-Encoding=${enc}`;
    });

    await perf.check("Bundle budgets: index.html gzip <= 25KB & entry JS gzip <= 45KB", 5, async () => {
      assert(fs.existsSync(indexHtmlPath), "dist/index.html does not exist (run npm run build)");
      const htmlGzKb = zlib.gzipSync(Buffer.from(indexHtml, "utf8")).length / 1024;
      assert(
        htmlGzKb <= 25,
        `dist/index.html gzip is ${htmlGzKb.toFixed(2)} KB (budget <= 25 KB)`
      );
      const entryMatch = indexHtml.match(
        /<script\b[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/i
      );
      assert(entryMatch, "Could not find module entry <script> in dist/index.html");
      const entryRel = entryMatch[1].replace(/^\/+/, "");
      const entryPath = path.join(DIST_DIR, entryRel);
      assert(fs.existsSync(entryPath), `Entry JS not found at ${entryRel}`);
      const entryGzKb = zlib.gzipSync(fs.readFileSync(entryPath)).length / 1024;
      assert(
        entryGzKb <= 45,
        `Landing entry JS (${entryRel}) gzip is ${entryGzKb.toFixed(2)} KB (budget <= 45 KB)`
      );
      return `index.html=${htmlGzKb.toFixed(2)}KB gz, ${path.basename(entryPath)}=${entryGzKb.toFixed(2)}KB gz`;
    });

    await perf.check("/orbit_sim.wasm immutable caching & application/wasm MIME", 3, async () => {
      const res = await rawHttpRequest(port, "/orbit_sim.wasm");
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      const cc = String(res.headers["cache-control"] || "");
      const ct = String(res.headers["content-type"] || "");
      assert(
        cc === "public, max-age=31536000, immutable",
        `Expected Cache-Control "public, max-age=31536000, immutable", got "${cc}"`
      );
      assert(ct === "application/wasm", `Expected Content-Type "application/wasm", got "${ct}"`);
      return `Cache-Control="${cc}", Content-Type="${ct}"`;
    });

    await perf.check("index.html preloads /orbit_sim.wasm & has zero inline <script> tags", 3, async () => {
      assert(
        indexHtml.includes('<link rel="preload" href="/orbit_sim.wasm"'),
        'dist/index.html missing <link rel="preload" href="/orbit_sim.wasm"'
      );
      const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
      let match;
      let inlineCount = 0;
      while ((match = scriptRe.exec(indexHtml)) !== null) {
        const attrs = match[1] || "";
        const body = (match[2] || "").trim();
        const hasSrc = /\bsrc\s*=/i.test(attrs);
        if (!hasSrc || body.length > 0) inlineCount += 1;
      }
      assert(inlineCount === 0, `Found ${inlineCount} inline <script> tag(s) in dist/index.html`);
      return "WASM preload present, 0 inline scripts";
    });

    await perf.check("excalidraw-vendor code-split & not statically referenced in index.html", 4, async () => {
      const assetsDir = path.join(DIST_DIR, "assets");
      const assetFiles = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : [];
      const hasSplitChunk = assetFiles.some((f) => /^excalidraw-vendor-.*\.js$/i.test(f));
      assert(hasSplitChunk, "No excalidraw-vendor-*.js chunk found in dist/assets/");
      const staticRefs = indexHtml.match(/excalidraw-vendor[^\s"'<>]*/gi) || [];
      assert(
        staticRefs.length === 0,
        `dist/index.html statically references excalidraw-vendor: ${staticRefs.join(", ")}`
      );
      return "excalidraw-vendor isolated from landing index.html";
    });

    suites.push(perf.summary());

    // =========================================================================
    // SUITE 2: Security Controls (25 pts)
    // =========================================================================
    const sec = new SuiteCollector("security", "Security Controls", 25);

    await sec.check("Security headers on GET / (CSP, nosniff, DENY, Referrer-Policy)", 4, async () => {
      const res = await rawHttpRequest(port, "/");
      const csp = String(res.headers["content-security-policy"] || "");
      const xcto = String(res.headers["x-content-type-options"] || "");
      const xfo = String(res.headers["x-frame-options"] || "");
      const rp = String(res.headers["referrer-policy"] || "");
      assert(csp.includes("frame-ancestors 'none'"), "CSP missing frame-ancestors 'none'");
      assert(csp.includes("object-src 'none'"), "CSP missing object-src 'none'");
      assert(xcto.toLowerCase() === "nosniff", `Expected X-Content-Type-Options: nosniff, got "${xcto}"`);
      assert(xfo.toUpperCase() === "DENY", `Expected X-Frame-Options: DENY, got "${xfo}"`);
      assert(rp.length > 0, "Missing Referrer-Policy header");
      return `CSP + nosniff + DENY + Referrer-Policy="${rp}"`;
    });

    await sec.check("Zero leaked secrets (AQ., AIza, GEMINI_API_KEY) in dist/", 4, async () => {
      const textExts = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".map"]);
      const patterns = [
        { label: "AQ.", re: /\bAQ\.[A-Za-z0-9_-]{8,}/ },
        { label: "AIza", re: /AIza[0-9A-Za-z_-]{10,}/ },
        { label: "GEMINI_API_KEY", re: /GEMINI_API_KEY/ },
      ];
      const leaks = [];
      for (const file of walkFiles(DIST_DIR)) {
        if (!textExts.has(path.extname(file).toLowerCase())) continue;
        const content = fs.readFileSync(file, "utf8");
        for (const p of patterns) {
          if (p.re.test(content)) {
            leaks.push(`${path.relative(ROOT_DIR, file)} (${p.label})`);
          }
        }
      }
      assert(leaks.length === 0, `Potential secret leak(s) in dist/: ${leaks.join("; ")}`);
      return "0 secret patterns found across dist/";
    });

    await sec.check("Path traversal blocked (GET /../../.env and /%2e%2e/.env)", 3, async () => {
      const r1 = await rawHttpRequest(port, "/../../.env");
      const r2 = await rawHttpRequest(port, "/%2e%2e/.env");
      for (const [label, r] of [
        ["/../../.env", r1],
        ["/%2e%2e/.env", r2],
      ]) {
        assert(
          [400, 403, 404].includes(r.status),
          `${label} returned ${r.status} (expected 400/403/404)`
        );
        assert(
          !r.text.includes("GEMINI_API_KEY") && !r.text.includes("GOOGLE_API_KEY"),
          `${label} leaked .env content!`
        );
      }
      return `/../../.env -> ${r1.status}, /%2e%2e/.env -> ${r2.status}`;
    });

    await sec.check("/api/diagnostics returns 403 without token & 200 with valid token", 3, async () => {
      const noTok = await rawHttpRequest(port, "/api/diagnostics");
      assert(noTok.status === 403, `Expected 403 without token, got ${noTok.status}`);
      const badTok = await rawHttpRequest(port, "/api/diagnostics", {
        headers: { "X-Orbit-Diagnostics-Token": "wrong-token" },
      });
      assert(badTok.status === 403, `Expected 403 with bad token, got ${badTok.status}`);
      const goodTok = await rawHttpRequest(port, "/api/diagnostics", {
        headers: { "X-Orbit-Diagnostics-Token": EVAL_DIAG_TOKEN },
      });
      assert(goodTok.status === 200, `Expected 200 with valid token, got ${goodTok.status}`);
      return "403 (no token), 403 (wrong token), 200 (valid token)";
    });

    const secSlug = `eval-sec-${crypto.randomBytes(3).toString("hex")}`;
    const secSecret = "host-secret-eval-999";

    await sec.check("Unauthenticated DELETE & checkpoint on /api/planets/:slug rejected (403)", 3, async () => {
      const createRes = await rawHttpRequest(port, "/api/planets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Orbit-Host-Secret": secSecret,
        },
        body: JSON.stringify({
          slug: secSlug,
          title: "Eval Private Planet",
          visibility: "private",
        }),
      });
      assert(createRes.status === 200, `Setup POST /api/planets failed: ${createRes.status}`);

      const delNoAuth = await rawHttpRequest(port, `/api/planets/${secSlug}`, {
        method: "DELETE",
      });
      assert(delNoAuth.status === 403, `Expected 403 on unauth DELETE, got ${delNoAuth.status}`);

      const cpNoAuth = await rawHttpRequest(port, `/api/planets/${secSlug}/checkpoint`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert(cpNoAuth.status === 403, `Expected 403 on unauth checkpoint, got ${cpNoAuth.status}`);
      return "DELETE=403, checkpoint=403 without X-Orbit-Host-Secret";
    });

    await sec.check("Private planet GET returns 403 without X-Orbit-Host-Secret & 200 with it", 3, async () => {
      const noAuth = await rawHttpRequest(port, `/api/planets/${secSlug}`);
      assert(noAuth.status === 403, `Expected 403 without secret, got ${noAuth.status}`);
      const withAuth = await rawHttpRequest(port, `/api/planets/${secSlug}`, {
        headers: { "X-Orbit-Host-Secret": secSecret },
      });
      assert(withAuth.status === 200, `Expected 200 with secret, got ${withAuth.status}`);
      assert(withAuth.json?.planet?.slug === secSlug, "Returned planet slug mismatch");
      // Cleanup
      await rawHttpRequest(port, `/api/planets/${secSlug}`, {
        method: "DELETE",
        headers: { "X-Orbit-Host-Secret": secSecret },
      });
      return "GET private: 403 without secret, 200 with secret";
    });

    await sec.check("WebSocket security (origin, invalid slug, dup peerId, bad Yjs, non-captain kick)", 5, async () => {
      // 1. Foreign origin -> 403
      let originRejected = false;
      try {
        const wsBadOrigin = await connectWs(port, "/ws?room=eval-ws-sec&peer=p1", {
          Origin: "https://evil.example",
        });
        wsBadOrigin.terminate();
      } catch (err) {
        if (err.statusCode === 403) originRejected = true;
      }
      assert(originRejected, "WS did not reject foreign Origin: https://evil.example with 403");

      // 2. Invalid slug -> close 1008
      const wsBadSlug = await connectWs(port, "/ws?room=../bad&peer=p1");
      const badSlugClose = await waitForWsClose(wsBadSlug);
      assert(
        badSlugClose.code === 1008,
        `Expected close 1008 for invalid slug, got ${badSlugClose.code}`
      );

      // 3. Connect captain p1, then duplicate peerId p1 -> close 1008
      const wsRoom = `eval-ws-sec-${crypto.randomBytes(2).toString("hex")}`;
      const ws1 = await connectWs(port, `/ws?room=${wsRoom}&peer=p1`);
      await waitForWsMessage(ws1, (m) => m.type === "yjs-sync-res");

      const wsDup = await connectWs(port, `/ws?room=${wsRoom}&peer=p1`);
      const dupClose = await waitForWsClose(wsDup);
      assert(
        dupClose.code === 1008,
        `Expected close 1008 for duplicate peerId, got ${dupClose.code}`
      );

      // 4. Malformed non-Yjs yjs-update -> ORBIT_WS_INVALID_YJS
      const errYjsPromise = waitForWsMessage(
        ws1,
        (m) => m.type === "error" && m.code === "ORBIT_WS_INVALID_YJS",
        2000,
        "ORBIT_WS_INVALID_YJS"
      );
      ws1.send(
        JSON.stringify({
          type: "yjs-update",
          update: Buffer.from("not-valid-yjs-binary-payload-!!!").toString("base64"),
        })
      );
      await errYjsPromise;

      // 5. Non-captain peer p2 sends crew-kick -> ORBIT_WS_CAPTAIN_DENIED
      const ws2 = await connectWs(port, `/ws?room=${wsRoom}&peer=p2`);
      await waitForWsMessage(ws2, (m) => m.type === "yjs-sync-res", 2000, "yjs-sync-res");
      const errKickPromise = waitForWsMessage(
        ws2,
        (m) => m.type === "error" && m.code === "ORBIT_WS_CAPTAIN_DENIED",
        2000,
        "ORBIT_WS_CAPTAIN_DENIED"
      );
      ws2.send(JSON.stringify({ type: "crew-kick", payload: { targetPeerId: "p1" } }));
      await errKickPromise;

      ws1.close();
      ws2.close();
      await Promise.allSettled([waitForWsClose(ws1), waitForWsClose(ws2)]);
      return "Origin=403, badSlug=1008, dupPeer=1008, badYjs=INVALID_YJS, kick=CAPTAIN_DENIED";
    });

    suites.push(sec.summary());

    // =========================================================================
    // SUITE 3: Distributed Backend & Real-Time CRDT Sync (20 pts)
    // =========================================================================
    const dist = new SuiteCollector("distributed", "Distributed Backend & Real-Time CRDT Sync", 20);

    await dist.check("Two-peer Yjs CRDT text sync over /ws within 500ms", 5, async () => {
      const ws1 = await connectWs(port, "/ws?room=eval-room-1&peer=p1");
      await waitForWsMessage(ws1, (m) => m.type === "yjs-sync-res");
      const ws2 = await connectWs(port, "/ws?room=eval-room-1&peer=p2");
      await waitForWsMessage(ws2, (m) => m.type === "yjs-sync-res");

      const doc1 = new Y.Doc();
      const doc2 = new Y.Doc();
      const expectedText = "ORBIT CRDT sync verified across peers";
      doc1.getText("shared").insert(0, expectedText);
      const updateB64 = Buffer.from(Y.encodeStateAsUpdate(doc1)).toString("base64");

      const t0 = performance.now();
      const recvPromise = waitForWsMessage(ws2, (m) => m.type === "yjs-update", 500);
      ws1.send(JSON.stringify({ type: "yjs-update", update: updateB64 }));
      const msg = await recvPromise;
      const syncMs = Number((performance.now() - t0).toFixed(2));

      Y.applyUpdate(doc2, Uint8Array.from(Buffer.from(msg.update, "base64")));
      const actualText = doc2.getText("shared").toString();
      assert(actualText === expectedText, `CRDT text mismatch: "${actualText}"`);
      assert(syncMs < 500, `Sync latency ${syncMs}ms exceeded 500ms`);

      ws1.close();
      ws2.close();
      await Promise.allSettled([waitForWsClose(ws1), waitForWsClose(ws2)]);
      return `CRDT merged exact text in ${syncMs}ms`;
    });

    await dist.check("WebSocket ping -> pong RTT works over /ws", 3, async () => {
      const ws = await connectWs(port, "/ws?room=eval-ping-room&peer=pinger");
      await waitForWsMessage(ws, (m) => m.type === "yjs-sync-res");
      const sentTs = Date.now();
      const t0 = performance.now();
      const pongPromise = waitForWsMessage(ws, (m) => m.type === "pong", 500);
      ws.send(JSON.stringify({ type: "ping", ts: sentTs }));
      const pong = await pongPromise;
      const rttMs = Number((performance.now() - t0).toFixed(2));
      assert(pong.ts === sentTs, `Expected pong.ts=${sentTs}, got ${pong.ts}`);
      ws.close();
      await waitForWsClose(ws);
      return `pong RTT=${rttMs}ms`;
    });

    await dist.check("Planet CRUD + Explore API returns live activeCount", 4, async () => {
      const pubSlug = `eval-pub-${crypto.randomBytes(3).toString("hex")}`;
      const hostSecret = "eval-pub-secret-123";
      const postRes = await rawHttpRequest(port, "/api/planets", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Orbit-Host-Secret": hostSecret,
        },
        body: JSON.stringify({
          slug: pubSlug,
          title: `EvalExploreTarget ${pubSlug}`,
          description: "Automated eval public planet",
          category: "engineering",
          visibility: "public",
        }),
      });
      assert(postRes.status === 200 && postRes.json?.ok, `POST /api/planets failed (${postRes.status})`);

      const wsPeer = await connectWs(port, `/ws?room=${pubSlug}&peer=explorer1`);
      await waitForWsMessage(wsPeer, (m) => m.type === "yjs-sync-res");

      const expRes = await rawHttpRequest(port, `/api/explore?q=${encodeURIComponent(pubSlug)}`);
      assert(expRes.status === 200 && expRes.json?.ok, `GET /api/explore failed (${expRes.status})`);
      const found = (expRes.json.planets || []).find((p) => p.slug === pubSlug);
      assert(found, `Created public planet "${pubSlug}" not returned by /api/explore`);
      assert(
        typeof found.activeCount === "number" && found.activeCount >= 1,
        `Expected activeCount >= 1, got ${found.activeCount}`
      );

      wsPeer.close();
      await waitForWsClose(wsPeer);
      await rawHttpRequest(port, `/api/planets/${pubSlug}`, {
        method: "DELETE",
        headers: { "X-Orbit-Host-Secret": hostSecret },
      });
      return `Explore returned ${pubSlug} with activeCount=${found.activeCount}`;
    });

    await dist.check("Encrypted S3/local snapshot round-trip & tamper detection", 4, async () => {
      const snapDir = path.join(evalTmpDir, "snapshots");
      const s3 = await createS3Service({ localDir: snapDir });
      const original = Buffer.from("ORBIT-TOP-SECRET-YJS-SNAPSHOT-PAYLOAD-12345", "utf8");
      await s3.putEncryptedSnapshot("eval-snap", 1, original);
      const decrypted = await s3.getEncryptedSnapshot("eval-snap", 1);
      assert(Buffer.isBuffer(decrypted) && decrypted.equals(original), "Decrypted snapshot did not match original bytes");

      // Verify ciphertext on disk is encrypted and tampering throws
      const encPath = path.join(snapDir, "eval-snap.v1.orbit.enc");
      const onDisk = fs.readFileSync(encPath);
      assert(!onDisk.includes(original), "Snapshot stored in plaintext on disk!");
      onDisk[onDisk.length - 1] ^= 0xff;
      fs.writeFileSync(encPath, onDisk);

      let tamperThrew = false;
      try {
        await s3.getEncryptedSnapshot("eval-snap", 1);
      } catch {
        tamperThrew = true;
      }
      assert(tamperThrew, "Tampered ciphertext did NOT throw on decrypt!");
      return `AES-256-GCM round-trip OK (${s3.mode}), tampered ciphertext rejected`;
    });

    await dist.check("SQLite WAL round-trip (append -> load -> compact -> purge)", 4, async () => {
      const walPath = path.join(evalTmpDir, "unit-wal.sqlite");
      const wal = await createSqliteWalService({ dbPath: walPath });
      try {
        wal.appendDelta("eval-wal-room", "ZGVsdGEx");
        wal.appendDelta("eval-wal-room", "ZGVsdGEy");
        const loaded = wal.loadRoomDeltas("eval-wal-room");
        assert(
          loaded.length === 2 && loaded[0] === "ZGVsdGEx" && loaded[1] === "ZGVsdGEy",
          `Unexpected loaded deltas: ${JSON.stringify(loaded)}`
        );
        wal.compactRoom("eval-wal-room", "bWVyZ2Vk");
        const compacted = wal.loadRoomDeltas("eval-wal-room");
        assert(
          compacted.length === 1 && compacted[0] === "bWVyZ2Vk",
          `Unexpected compacted deltas: ${JSON.stringify(compacted)}`
        );
        wal.purgeRoom("eval-wal-room");
        const purged = wal.loadRoomDeltas("eval-wal-room");
        assert(purged.length === 0, `Expected 0 deltas after purge, got ${purged.length}`);
        return `SQLite WAL (${wal.mode}): append/load/compact/purge verified`;
      } finally {
        wal.close();
      }
    });

    suites.push(dist.summary());

    // =========================================================================
    // SUITE 4: AI-Native Observability (15 pts)
    // =========================================================================
    const obs = new SuiteCollector("observability", "AI-Native Observability", 15);

    await obs.check("GET /api/health returns 200 with all 6 dependencies & realtime counts", 5, async () => {
      const res = await rawHttpRequest(port, "/api/health");
      assert(res.status === 200, `Expected 200 from /api/health, got ${res.status}`);
      const deps = res.json?.dependencies || {};
      const requiredDeps = ["postgres", "redis", "rabbitmq", "sqlite", "s3", "gemini"];
      for (const dep of requiredDeps) {
        assert(deps[dep] && deps[dep].status, `Missing dependency "${dep}" in /api/health`);
      }
      const rt = res.json?.realtime;
      assert(
        rt && typeof rt.activeRooms === "number" && typeof rt.activePeers === "number",
        "Missing numeric realtime.activeRooms/activePeers"
      );
      return `status=${res.json.status}, deps=${requiredDeps.join(",")}`;
    });

    await obs.check("Fault injection returns structured diagnostic JSON & X-Orbit-Trace-Id", 5, async () => {
      const badJsonRes = await rawHttpRequest(port, "/api/gemini/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{invalid-json",
      });
      const emptyPromptRes = await rawHttpRequest(port, "/api/gemini/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "   " }),
      });

      for (const [label, r] of [
        ["bad JSON", badJsonRes],
        ["empty prompt", emptyPromptRes],
      ]) {
        assert(r.status === 400, `${label}: expected 400, got ${r.status}`);
        const traceHeader = String(r.headers["x-orbit-trace-id"] || "");
        assert(traceHeader.length > 0, `${label}: missing X-Orbit-Trace-Id header`);
        const d = r.json || {};
        assert(d.traceId === traceHeader, `${label}: body.traceId does not match header`);
        assert(typeof d.code === "string" && d.code.startsWith("ORBIT_"), `${label}: invalid code`);
        assert(typeof d.subsystem === "string" && d.subsystem.length > 0, `${label}: missing subsystem`);
        assert(typeof d.rootCause === "string" && d.rootCause.length > 0, `${label}: missing rootCause`);
        assert(Array.isArray(d.remediation) && d.remediation.length > 0, `${label}: missing remediation[]`);
      }
      return `badJson=${badJsonRes.json.code}, emptyPrompt=${emptyPromptRes.json.code}`;
    });

    await obs.check("/api/diagnostics AI agent schema & secret scrubbing ([REDACTED])", 5, async () => {
      const fakeSecret = "AIzaSyFakeSecret1234567890";
      const clientRes = await rawHttpRequest(port, "/api/diagnostics/client", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "ORBIT_EVAL_CLIENT_TEST",
          subsystem: "eval",
          summary: fakeSecret,
          context: { apiKey: fakeSecret, note: fakeSecret },
        }),
      });
      assert(clientRes.status === 202, `Expected 202 from /api/diagnostics/client, got ${clientRes.status}`);

      const diagRes = await rawHttpRequest(port, "/api/diagnostics", {
        headers: { "X-Orbit-Diagnostics-Token": EVAL_DIAG_TOKEN },
      });
      assert(diagRes.status === 200, `Expected 200 from /api/diagnostics, got ${diagRes.status}`);
      const report = diagRes.json || {};
      assert(report.schema === "orbit.ai-diagnostics.v1", `Unexpected schema: ${report.schema}`);
      assert(
        typeof report.instructionsForAiAgent === "string" && report.instructionsForAiAgent.length > 10,
        "Missing instructionsForAiAgent"
      );
      assert(
        report.latencyPercentiles && typeof report.latencyPercentiles === "object",
        "Missing latencyPercentiles"
      );
      assert(Array.isArray(report.recentDiagnostics), "Missing recentDiagnostics[]");
      assert(!diagRes.text.includes(fakeSecret), "Secret was NOT scrubbed in /api/diagnostics!");
      const foundDiag = report.recentDiagnostics.find((d) => d.code === "ORBIT_EVAL_CLIENT_TEST");
      assert(foundDiag, "Client diagnostic not found in recentDiagnostics");
      assert(
        foundDiag.summary === "[REDACTED]" && foundDiag.context?.apiKey === "[REDACTED]",
        `Expected [REDACTED], got summary="${foundDiag.summary}", apiKey="${foundDiag.context?.apiKey}"`
      );
      return "schema=orbit.ai-diagnostics.v1, secret redacted to [REDACTED]";
    });

    suites.push(obs.summary());

    // =========================================================================
    // SUITE 5: Nebula AI Safety & Contracts (10 pts)
    // =========================================================================
    const ai = new SuiteCollector("nebula-ai", "Nebula AI Safety & Contracts", 10);

    await ai.check("GET /api/gemini/status returns 200 with defaultModel & models allowlist", 3, async () => {
      const res = await rawHttpRequest(port, "/api/gemini/status");
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      const d = res.json || {};
      assert(typeof d.defaultModel === "string" && d.defaultModel.length > 0, "Missing defaultModel");
      assert(Array.isArray(d.models) && d.models.length > 0, "Missing models allowlist");
      assert(d.models.includes(d.defaultModel), "defaultModel is not in models allowlist");
      return `defaultModel=${d.defaultModel}, models=[${d.models.join(", ")}]`;
    });

    await ai.check("POST /api/gemini/stream rejects oversized prompt (>24,000 chars) with 400", 4, async () => {
      const res = await rawHttpRequest(port, "/api/gemini/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "A".repeat(24_005) }),
      });
      assert(res.status === 400, `Expected 400, got ${res.status}`);
      assert(
        res.json?.code === "ORBIT_AI_PROMPT_TOO_LONG",
        `Expected code ORBIT_AI_PROMPT_TOO_LONG, got ${res.json?.code}`
      );
      return `400 ${res.json.code}`;
    });

    await ai.check("Static check: room-context.ts enforces Nebula identity & untrusted-data boundary", 3, async () => {
      const ctxPath = path.join(ROOT_DIR, "src", "workspace", "room-context.ts");
      const src = fs.readFileSync(ctxPath, "utf8");
      assert(/Your name is Nebula/i.test(src), "Missing Nebula identity rule in room-context.ts");
      assert(/owned by ORBIT/i.test(src), "Missing ORBIT ownership rule in room-context.ts");
      assert(/SECURITY BOUNDARY/i.test(src), "Missing SECURITY BOUNDARY in room-context.ts");
      assert(/untrusted/i.test(src), "Missing untrusted-data directive in room-context.ts");
      return "Nebula/ORBIT identity + SECURITY BOUNDARY verified";
    });

    suites.push(ai.summary());

    // =========================================================================
    // SUITE 6: Functional Route & SPA Health (10 pts)
    // =========================================================================
    const routes = new SuiteCollector("routes", "Functional Route & SPA Health", 10);

    await routes.check("SPA routes (/, /explore, /dashboard, /signin, /p/testroom123) return 200 HTML", 6, async () => {
      const spaPaths = ["/", "/explore", "/dashboard", "/signin", "/p/testroom123"];
      for (const p of spaPaths) {
        const res = await rawHttpRequest(port, p);
        assert(res.status === 200, `${p} returned ${res.status}`);
        const ct = String(res.headers["content-type"] || "");
        assert(ct.includes("text/html"), `${p} Content-Type was "${ct}"`);
        assert(/<!doctype html>/i.test(res.text), `${p} body missing <!doctype html>`);
      }
      return `All ${spaPaths.length} SPA routes returned 200 text/html`;
    });

    await routes.check("GET /api/unknown-route returns 404 JSON (ORBIT_API_NOT_FOUND)", 4, async () => {
      const res = await rawHttpRequest(port, "/api/unknown-route");
      assert(res.status === 404, `Expected 404, got ${res.status}`);
      const ct = String(res.headers["content-type"] || "");
      assert(ct.includes("application/json"), `Expected application/json, got "${ct}"`);
      assert(
        res.json?.code === "ORBIT_API_NOT_FOUND",
        `Expected code ORBIT_API_NOT_FOUND, got ${res.json?.code}`
      );
      return `404 ${res.json.code}`;
    });

    suites.push(routes.summary());

    // =========================================================================
    // Aggregate & Print Scorecard
    // =========================================================================
    const totalEarned = suites.reduce((s, x) => s + x.earned, 0);
    const totalMax = suites.reduce((s, x) => s + x.maxPoints, 0);
    const secSuite = suites.find((s) => s.id === "security");
    const securityFailures = secSuite ? secSuite.failedCount : 0;
    const passed = totalEarned >= 90 && securityFailures === 0;

    const scorecard = {
      schema: "orbit.eval-scorecard.v1",
      startedAt,
      completedAt: new Date().toISOString(),
      nodeVersion: process.version,
      totalScore: totalEarned,
      maxScore: totalMax,
      securityFailures,
      passed,
      suites,
    };

    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.writeFileSync(REPORT_PATH, JSON.stringify(scorecard, null, 2) + "\n", "utf8");

    console.log("");
    console.log("==========================================================================");
    console.log("                        ORBIT EVALUATION SCORECARD                        ");
    console.log("==========================================================================");
    console.log(
      `${"Suite".padEnd(44)} ${"Score".padStart(10)} ${"Checks".padStart(10)} ${"Status".padStart(8)}`
    );
    console.log("--------------------------------------------------------------------------");
    for (const s of suites) {
      const scoreStr = `${s.earned}/${s.maxPoints}`;
      const chkStr = `${s.passedCount}/${s.checks.length}`;
      const stStr = s.failedCount === 0 ? "PASS" : "FAIL";
      console.log(
        `${s.name.padEnd(44)} ${scoreStr.padStart(10)} ${chkStr.padStart(10)} ${stStr.padStart(8)}`
      );
    }
    console.log("--------------------------------------------------------------------------");
    console.log(
      `${"TOTAL".padEnd(44)} ${`${totalEarned}/${totalMax}`.padStart(10)} ${"".padStart(10)} ${(passed ? "PASS" : "FAIL").padStart(8)}`
    );
    console.log(`Security Failures: ${securityFailures}  |  Gate: score >= 90 && securityFailures == 0`);
    console.log(`Report written: ${path.relative(ROOT_DIR, REPORT_PATH)}`);
    console.log("==========================================================================");

    const failedChecks = suites.flatMap((s) =>
      s.checks.filter((c) => !c.passed).map((c) => ({ suite: s.name, ...c }))
    );
    if (failedChecks.length > 0) {
      console.log("\nFAILED CHECKS:");
      for (const f of failedChecks) {
        console.log(`  [FAIL] (${f.suite}) ${f.name} (-${f.weight} pts)`);
        console.log(`         -> ${f.detail}`);
      }
    }
    console.log("");

    return passed ? 0 : 1;
  } finally {
    await orbit.shutdown();
    try {
      fs.rmSync(evalTmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors on Windows file locks
    }
  }
}

runAllEvals()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error("[orbit-eval] fatal error:", err);
    process.exit(1);
  });
