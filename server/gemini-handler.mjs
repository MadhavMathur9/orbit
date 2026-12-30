import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";
import { createDiagnostic, createTraceId } from "./observability.mjs";

const ALLOWED_MODELS = new Set([
  "gemini-helium",
  "gemini-4-neon",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
]);
const DEFAULT_MODEL = "gemini-3.1-flash-lite";
const MAX_PROMPT_CHARS = 24_000;
const MAX_SYSTEM_CHARS = 16_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const AI_RATE_LIMIT_PER_MIN = 25;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(__dirname, "..");

function readDotEnvKey() {
  const envFile = path.join(WORKSPACE_ROOT, ".env");
  try {
    if (!fs.existsSync(envFile)) return "";
    const raw = fs.readFileSync(envFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const k = trimmed.slice(0, eqIdx).trim();
      if (k !== "GEMINI_API_KEY" && k !== "GOOGLE_API_KEY") continue;
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (val) return val;
    }
  } catch {
    // ignore unreadable .env
  }
  return "";
}

export function getServerGeminiKey() {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    readDotEnvKey() ||
    ""
  ).trim();
}

function isVertexExpressKey() {
  return (
    process.env.GOOGLE_GENAI_USE_VERTEXAI === "true" ||
    process.env.GOOGLE_GENAI_USE_ENTERPRISE === "true"
  );
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new Error("BODY_TOO_LARGE"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sendJson(res, status, data, traceId) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (traceId) res.setHeader("X-Orbit-Trace-Id", traceId);
  res.end(JSON.stringify(data));
}

function writeSseEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function buildGenerateContentHistory(history, prompt) {
  const contents = [];
  if (Array.isArray(history)) {
    for (const turn of history.slice(-14)) {
      if (!turn || typeof turn.text !== "string" || !turn.text.trim()) continue;
      const role = turn.role === "model" ? "model" : "user";
      contents.push({
        role,
        parts: [{ text: turn.text.trim().slice(0, 4000) }],
      });
    }
  }
  contents.push({
    role: "user",
    parts: [{ text: prompt }],
  });
  return contents;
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

export function attachGeminiMiddleware(middlewares, hooks = {}) {
  const { redis = null, rabbitmq = null, obs = null } = hooks;
  const fallbackRl = new Map();

  async function checkAiRateLimit(ip) {
    if (redis && typeof redis.checkRateLimit === "function") {
      return redis.checkRateLimit(`ai:${ip}`, AI_RATE_LIMIT_PER_MIN, 60);
    }
    const now = Date.now();
    if (fallbackRl.size > 5000) {
      for (const [k, v] of fallbackRl.entries()) {
        if (v.resetAt <= now) fallbackRl.delete(k);
      }
    }
    let entry = fallbackRl.get(ip);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + 60_000 };
      fallbackRl.set(ip, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= AI_RATE_LIMIT_PER_MIN,
      remaining: Math.max(0, AI_RATE_LIMIT_PER_MIN - entry.count),
      resetInSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  middlewares.use(async (req, res, next) => {
    const rawUrl = req.url || "";
    const pathname = rawUrl.split("?")[0];
    const traceId = String(req.headers["x-orbit-trace-id"] || "").trim() || createTraceId();

    if (pathname === "/api/gemini/status" && req.method === "GET") {
      const serverKey = getServerGeminiKey();
      sendJson(
        res,
        200,
        {
          configured: Boolean(serverKey),
          defaultModel: DEFAULT_MODEL,
          models: Array.from(ALLOWED_MODELS),
        },
        traceId
      );
      return;
    }

    if (pathname === "/api/gemini/stream" && req.method === "POST") {
      const t0 = performance.now();
      if (obs) obs.counters.aiRequests += 1;

      const ip = getClientIp(req);
      const rl = await checkAiRateLimit(ip);
      res.setHeader("X-RateLimit-Remaining", String(rl.remaining));
      if (!rl.allowed) {
        const diag = createDiagnostic({
          code: "ORBIT_AI_RATE_LIMITED",
          severity: "warn",
          subsystem: "nebula-ai",
          sourceFile: "server/gemini-handler.mjs",
          summary: "Nebula AI rate limit exceeded.",
          rootCause: `Exceeded ${AI_RATE_LIMIT_PER_MIN} AI requests per minute from this client.`,
          remediation: [
            `Wait ${rl.resetInSec}s before retrying.`,
            "Adjust AI_RATE_LIMIT_PER_MIN if legitimate multi-user traffic shares one NAT IP.",
          ],
          traceId,
          statusCode: 429,
        });
        obs?.recordDiagnostic(diag);
        res.setHeader("Retry-After", String(rl.resetInSec));
        sendJson(res, 429, diag.toPublicJSON(), traceId);
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const tooLarge = err instanceof Error && err.message === "BODY_TOO_LARGE";
        const diag = createDiagnostic({
          code: tooLarge ? "ORBIT_AI_PAYLOAD_TOO_LARGE" : "ORBIT_AI_BAD_JSON",
          severity: "warn",
          subsystem: "nebula-ai",
          sourceFile: "server/gemini-handler.mjs",
          summary: tooLarge ? "Nebula request body exceeded 2 MB limit." : "Invalid JSON request body.",
          rootCause: tooLarge
            ? "Payload size exceeded MAX_BODY_BYTES."
            : "Request body could not be parsed as valid JSON.",
          remediation: [
            "Ensure client sends Content-Type: application/json with bounded room context.",
          ],
          traceId,
          statusCode: tooLarge ? 413 : 400,
        });
        sendJson(res, diag.statusCode, diag.toPublicJSON(), traceId);
        return;
      }

      const apiKey = getServerGeminiKey();
      if (!apiKey) {
        const diag = createDiagnostic({
          code: "ORBIT_AI_NOT_CONFIGURED",
          severity: "error",
          subsystem: "nebula-ai",
          sourceFile: "server/gemini-handler.mjs",
          summary: "Nebula AI backend service is not configured.",
          rootCause: "Neither GEMINI_API_KEY nor GOOGLE_API_KEY is set on the server.",
          remediation: [
            "Set GEMINI_API_KEY in the server environment or AWS Secrets Manager and restart.",
          ],
          traceId,
          statusCode: 503,
        });
        obs?.recordDiagnostic(diag);
        sendJson(res, 503, diag.toPublicJSON(), traceId);
        return;
      }

      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        const diag = createDiagnostic({
          code: "ORBIT_AI_EMPTY_PROMPT",
          severity: "warn",
          subsystem: "nebula-ai",
          sourceFile: "server/gemini-handler.mjs",
          summary: "Prompt cannot be empty.",
          rootCause: "Received empty or non-string prompt field.",
          remediation: ["Provide a non-empty prompt string in the JSON request body."],
          traceId,
          statusCode: 400,
        });
        sendJson(res, 400, diag.toPublicJSON(), traceId);
        return;
      }

      if (prompt.length > MAX_PROMPT_CHARS) {
        const diag = createDiagnostic({
          code: "ORBIT_AI_PROMPT_TOO_LONG",
          severity: "warn",
          subsystem: "nebula-ai",
          sourceFile: "server/gemini-handler.mjs",
          summary: `Prompt exceeds maximum length (${MAX_PROMPT_CHARS} chars).`,
          rootCause: "Client sent an unbounded prompt exceeding MAX_PROMPT_CHARS.",
          remediation: ["Trim or window prompt context in src/workspace/room-context.ts."],
          traceId,
          statusCode: 400,
        });
        sendJson(res, 400, diag.toPublicJSON(), traceId);
        return;
      }

      const requestedModel = typeof body.model === "string" ? body.model.trim() : DEFAULT_MODEL;
      const model = ALLOWED_MODELS.has(requestedModel) ? requestedModel : DEFAULT_MODEL;
      const systemInstruction =
        typeof body.systemInstruction === "string" && body.systemInstruction.trim()
          ? body.systemInstruction.trim().slice(0, MAX_SYSTEM_CHARS)
          : undefined;
      const previousInteractionId =
        typeof body.previousInteractionId === "string" && body.previousInteractionId.trim()
          ? body.previousInteractionId.trim().slice(0, 128)
          : undefined;
      const history = Array.isArray(body.history) ? body.history : [];

      req.setTimeout?.(0);
      res.setTimeout?.(0);
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Orbit-Trace-Id", traceId);
      res.flushHeaders?.();
      res.write(": open\n\n");

      let clientClosed = false;
      res.on("close", () => {
        if (!res.writableEnded) clientClosed = true;
      });

      const keepaliveTimer = setInterval(() => {
        if (!clientClosed && !res.writableEnded) {
          try {
            res.write(": ping\n\n");
          } catch {
            clientClosed = true;
          }
        }
      }, 10_000);

      let responseChars = 0;
      let emittedAny = false;
      let activeModel = model;

      const runStreamWithModel = async (targetModel) => {
        if (isVertexExpressKey()) {
          const ai = new GoogleGenAI({ vertexai: true, apiKey });
          const contents = buildGenerateContentHistory(history, prompt);
          const stream = await ai.models.generateContentStream({
            model: targetModel,
            contents,
            config: systemInstruction ? { systemInstruction } : undefined,
          });

          for await (const chunk of stream) {
            if (clientClosed) break;
            const textChunk = typeof chunk?.text === "string" ? chunk.text : "";
            if (textChunk) {
              emittedAny = true;
              responseChars += textChunk.length;
              writeSseEvent(res, "delta", { text: textChunk });
            }
          }

          if (!clientClosed) {
            writeSseEvent(res, "done", { interactionId: "", traceId });
            res.end();
          }
          return;
        }

        const ai = new GoogleGenAI({ apiKey });
        const thinkingCfg = {
          thinking_level: "medium",
          thinking_summaries: "auto",
        };
        let stream;
        try {
          stream = await ai.interactions.create({
            model: targetModel,
            input: prompt,
            ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
            ...(previousInteractionId ? { previous_interaction_id: previousInteractionId } : {}),
            generation_config: thinkingCfg,
            stream: true,
          });
        } catch {
          try {
            stream = await ai.interactions.create({
              model: targetModel,
              input: prompt,
              ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
              generation_config: thinkingCfg,
              stream: true,
            });
          } catch {
            stream = await ai.interactions.create({
              model: targetModel,
              input: prompt,
              ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
              ...(previousInteractionId ? { previous_interaction_id: previousInteractionId } : {}),
              stream: true,
            });
          }
        }

        let interactionId = "";
        for await (const event of stream) {
          if (clientClosed) break;
          if (event && typeof event === "object") {
            const maybeId = event.interaction?.id || event.interaction_id || "";
            if (typeof maybeId === "string" && maybeId) {
              interactionId = maybeId;
            }
          }
          if (event?.event_type === "step.delta" || event?.event_type === "content.delta") {
            if (
              event.delta?.type === "thought_summary" ||
              event.delta?.type === "thought"
            ) {
              const content = event.delta.content;
              const thoughtChunk =
                typeof content === "string"
                  ? content
                  : typeof content?.text === "string"
                    ? content.text
                    : typeof event.delta.text === "string"
                      ? event.delta.text
                      : "";
              if (thoughtChunk) {
                emittedAny = true;
                writeSseEvent(res, "thought", { text: thoughtChunk });
              }
            } else if (event.delta?.type === "text") {
              const textChunk = event.delta.text ?? "";
              if (textChunk) {
                emittedAny = true;
                responseChars += textChunk.length;
                writeSseEvent(res, "delta", { text: textChunk });
              }
            }
          }
        }

        if (!clientClosed) {
          writeSseEvent(res, "done", { interactionId, traceId });
          res.end();
        }
      };

      try {
        try {
          await runStreamWithModel(activeModel);
        } catch (primaryErr) {
          if (!emittedAny && !clientClosed && activeModel !== DEFAULT_MODEL) {
            obs?.recordDiagnostic(
              createDiagnostic({
                code: "ORBIT_AI_MODEL_FALLBACK",
                severity: "warn",
                subsystem: "nebula-ai",
                sourceFile: "server/gemini-handler.mjs",
                summary: `Model "${activeModel}" unavailable; falling back to "${DEFAULT_MODEL}".`,
                rootCause: primaryErr instanceof Error ? primaryErr.message : "Primary model failed",
                remediation: ["Verify tier quota for higher-tier Gemini models."],
                context: { requestedModel: activeModel, fallbackModel: DEFAULT_MODEL },
                traceId,
              })
            );
            activeModel = DEFAULT_MODEL;
            await runStreamWithModel(activeModel);
          } else {
            throw primaryErr;
          }
        }

        const durationMs = Math.round(performance.now() - t0);
        obs?.recordLatency("gemini", durationMs);
        void rabbitmq?.publishEvent("nebula.usage", {
          traceId,
          model: activeModel,
          promptChars: prompt.length,
          responseChars,
          durationMs,
        });
      } catch (err) {
        if (obs) obs.counters.aiErrors += 1;
        const rawMsg = err instanceof Error && err.message ? err.message : "Nebula AI request failed.";
        const diag = createDiagnostic({
          code: "ORBIT_AI_UPSTREAM_ERR",
          severity: "error",
          subsystem: "nebula-ai",
          sourceFile: "server/gemini-handler.mjs",
          summary: "Nebula AI upstream stream failed.",
          rootCause: rawMsg.replace(/(AIza|AQ\.)[A-Za-z0-9._-]+/g, "[REDACTED]"),
          remediation: [
            "Verify GEMINI_API_KEY validity and model availability.",
            "Check /api/diagnostics for upstream quota or network errors.",
          ],
          context: { model: activeModel, promptChars: prompt.length },
          traceId,
          statusCode: 502,
        });
        obs?.recordDiagnostic(diag);
        if (!clientClosed && !res.writableEnded) {
          writeSseEvent(res, "error", {
            message: diag.summary,
            code: diag.code,
            traceId: diag.traceId,
            rootCause: diag.rootCause,
            remediation: diag.remediation,
          });
          res.end();
        }
      } finally {
        clearInterval(keepaliveTimer);
      }
      return;
    }

    next();
  });
}
