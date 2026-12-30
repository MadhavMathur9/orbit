import {
  createClientTraceId,
  recordClientDiagnostic,
  recordPerfMetric,
} from "../observability.ts";

const MODEL_STORAGE = "orbit_gemini_model";

export type GeminiModelId =
  | "gemini-helium"
  | "gemini-4-neon"
  | "gemini-3.5-flash-lite"
  | "gemini-3.1-flash-lite";

export const GEMINI_MODELS: ReadonlyArray<{ id: GeminiModelId; label: string }> = [
  { id: "gemini-3.1-flash-lite", label: "Nebula Fast" },
  { id: "gemini-3.5-flash-lite", label: "Nebula Lite" },
  { id: "gemini-helium", label: "Nebula Deep" },
  { id: "gemini-4-neon", label: "Nebula Pro" },
];

export interface GeminiHistoryTurn {
  role: "user" | "model";
  text: string;
}

export function getSavedGeminiModel(): GeminiModelId {
  try {
    const saved = localStorage.getItem(MODEL_STORAGE);
    if (
      saved === "gemini-helium" ||
      saved === "gemini-4-neon" ||
      saved === "gemini-3.5-flash-lite" ||
      saved === "gemini-3.1-flash-lite"
    ) {
      return saved;
    }
  } catch {
    // ignore
  }
  return "gemini-3.1-flash-lite";
}

export function saveGeminiModel(model: GeminiModelId): void {
  try {
    localStorage.setItem(MODEL_STORAGE, model);
  } catch {
    // ignore
  }
}

export async function streamGeminiResponse(opts: {
  prompt: string;
  systemInstruction?: string;
  previousInteractionId?: string;
  history?: GeminiHistoryTurn[];
  model?: GeminiModelId;
  signal?: AbortSignal;
  onThought?: (delta: string, fullThought: string) => void;
  onDelta?: (delta: string, fullText: string) => void;
}): Promise<{ text: string; thought: string; interactionId: string }> {
  const maxAttempts = 2;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let emitted = false;
    try {
      return await streamGeminiOnce({
        ...opts,
        onThought: (d, full) => {
          emitted = true;
          opts.onThought?.(d, full);
        },
        onDelta: (d, full) => {
          emitted = true;
          opts.onDelta?.(d, full);
        },
      });
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        err instanceof TypeError || /network error|failed to fetch|load failed/i.test(msg);
      if (attempt < maxAttempts && !emitted && isTransient && !opts.signal?.aborted) {
        await new Promise((r) => window.setTimeout(r, 400));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function streamGeminiOnce(opts: {
  prompt: string;
  systemInstruction?: string;
  previousInteractionId?: string;
  history?: GeminiHistoryTurn[];
  model?: GeminiModelId;
  signal?: AbortSignal;
  onThought?: (delta: string, fullThought: string) => void;
  onDelta?: (delta: string, fullText: string) => void;
}): Promise<{ text: string; thought: string; interactionId: string }> {
  const model = opts.model || getSavedGeminiModel();
  const traceId = createClientTraceId();
  const t0 = performance.now();
  let recordedTtft = false;

  const res = await fetch("/api/gemini/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Orbit-Trace-Id": traceId,
    },
    signal: opts.signal,
    body: JSON.stringify({
      prompt: opts.prompt,
      systemInstruction: opts.systemInstruction,
      previousInteractionId: opts.previousInteractionId,
      history: opts.history,
      model,
    }),
  });

  if (!res.ok) {
    let msg = `Nebula proxy error (${res.status})`;
    let rootCause = msg;
    let remediation: string[] = ["Check /api/health and server AI backend configuration."];
    let code = `ORBIT_AI_HTTP_${res.status}`;
    try {
      const errJson = (await res.json()) as {
        message?: string;
        summary?: string;
        rootCause?: string;
        remediation?: string[];
        code?: string;
      };
      if (errJson.summary || errJson.message) msg = errJson.summary || errJson.message || msg;
      if (errJson.rootCause) rootCause = errJson.rootCause;
      if (Array.isArray(errJson.remediation) && errJson.remediation.length) {
        remediation = errJson.remediation;
      }
      if (errJson.code) code = errJson.code;
    } catch {
      // ignore
    }
    recordClientDiagnostic({
      traceId,
      code,
      subsystem: "nebula-ai",
      sourceFile: "src/workspace/gemini-client.ts",
      summary: msg,
      rootCause,
      remediation,
      context: { model, status: res.status },
    });
    throw new Error(msg);
  }

  if (!res.body) {
    throw new Error("Streaming response unavailable.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";
  let fullThought = "";
  let interactionId = "";

  const processFrame = (frame: string): void => {
    const lines = frame.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");
    let parsed: { text?: string; interactionId?: string; message?: string };
    try {
      parsed = JSON.parse(rawData) as {
        text?: string;
        interactionId?: string;
        message?: string;
      };
    } catch {
      return;
    }

    if (eventName === "thought" && typeof parsed.text === "string") {
      if (!recordedTtft) {
        recordedTtft = true;
        recordPerfMetric("aiTtftMs", performance.now() - t0);
      }
      fullThought += parsed.text;
      opts.onThought?.(parsed.text, fullThought);
    } else if (eventName === "delta" && typeof parsed.text === "string") {
      if (!recordedTtft) {
        recordedTtft = true;
        recordPerfMetric("aiTtftMs", performance.now() - t0);
      }
      fullText += parsed.text;
      opts.onDelta?.(parsed.text, fullText);
    } else if (eventName === "done" && typeof parsed.interactionId === "string") {
      interactionId = parsed.interactionId;
    } else if (eventName === "error") {
      recordClientDiagnostic({
        traceId,
        code: "ORBIT_AI_STREAM_ERROR",
        subsystem: "nebula-ai",
        sourceFile: "src/workspace/gemini-client.ts",
        summary: parsed.message || "Nebula streaming error.",
        rootCause: parsed.message || "Upstream SSE error event received.",
        remediation: ["Inspect /api/diagnostics with traceId to view upstream error details."],
      });
      throw new Error(parsed.message || "Nebula streaming error.");
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary).trim();
      buffer = buffer.slice(boundary + 2);
      if (frame) processFrame(frame);
      boundary = buffer.indexOf("\n\n");
    }
  }

  if (buffer.trim()) {
    processFrame(buffer.trim());
  }

  return { text: fullText, thought: fullThought, interactionId };
}
