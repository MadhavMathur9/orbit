import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { CloseIcon, NebulaLogoIcon } from "./doc-icons.tsx";
import { NebulaOrbIndicator } from "./NebulaOrbIndicator.tsx";
import {
  FlipChevron,
  ReasoningScroll,
  RingCheck,
  TextMorph,
} from "./motion-primitives.tsx";
import {
  GEMINI_MODELS,
  getSavedGeminiModel,
  saveGeminiModel,
  streamGeminiResponse,
  type GeminiModelId,
} from "./gemini-client.ts";
import { markdownToRichHtml } from "./markdown-render.ts";
import { buildRoomContextPacket, recordRoomAiTurn } from "./room-context.ts";

interface DocGeminiBarProps {
  open: boolean;
  readOnly: boolean;
  ydoc: Y.Doc;
  selectedText: string;
  docTitle: string;
  getDocText: () => string;
  getBoardElements: () => unknown[];
  onInsertAtCursor: (text: string) => void;
  onReplaceSelection: (text: string) => void;
  onInsertAsSuggestion: (text: string) => void;
  onStreamingChange?: (streaming: boolean) => void;
  onClose: () => void;
}

const SELECTION_PRESETS = [
  {
    id: "rewrite",
    label: "Rewrite clearer",
    prompt:
      "Rewrite the selected text so it is clearer, tighter, and well-structured while keeping all meaning.",
  },
  {
    id: "grammar",
    label: "Fix grammar",
    prompt:
      "Fix grammar, spelling, and punctuation in the selected text with minimal style changes.",
  },
  {
    id: "shorter",
    label: "Make shorter",
    prompt:
      "Condense the selected text to roughly half its length while preserving key points.",
  },
  {
    id: "expand",
    label: "Expand",
    prompt: "Expand the selected text with concrete supporting detail and transitions.",
  },
] as const;

const DOC_PRESETS = [
  {
    id: "summary",
    label: "Summarize room",
    prompt:
      "Provide a concise executive summary synthesizing what is currently in the document, drawing board, and chat.",
  },
  {
    id: "continue",
    label: "Continue writing",
    prompt:
      "Write the next natural paragraph or section matching this document's tone, drawing board architecture, and chat discussion.",
  },
  {
    id: "actions",
    label: "Action items",
    prompt:
      "Extract a concrete checklist of action items and open questions across the doc, board, and chat.",
  },
] as const;

export function DocGeminiBar({
  open,
  readOnly,
  ydoc,
  selectedText,
  docTitle,
  getDocText,
  getBoardElements,
  onInsertAtCursor,
  onReplaceSelection,
  onInsertAsSuggestion,
  onStreamingChange,
  onClose,
}: DocGeminiBarProps) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<GeminiModelId>(() => getSavedGeminiModel());
  const [streaming, setStreaming] = useState(false);
  const [output, setOutput] = useState("");
  const [thought, setThought] = useState("");
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [thoughtMs, setThoughtMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "loading" | "done">("idle");

  const abortRef = useRef<AbortController | null>(null);
  const thoughtStartRef = useRef<number | null>(null);

  useEffect(() => {
    onStreamingChange?.(streaming);
    return () => {
      if (streaming) onStreamingChange?.(false);
    };
  }, [streaming, onStreamingChange]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  if (!open) return null;

  const runPrompt = async (instructionText: string): Promise<void> => {
    const clean = instructionText.trim();
    if (!clean || streaming) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setStreaming(true);
    setErrorMsg("");
    setOutput("");
    setThought("");
    setThoughtMs(null);
    setThoughtOpen(false);
    thoughtStartRef.current = null;
    setCopyState("idle");

    const ctx = buildRoomContextPacket({
      ydoc,
      planetTitle: docTitle,
      docText: getDocText(),
      boardElements: getBoardElements(),
      selectedText,
      surface: "doc",
    });

    const userPayload = selectedText.trim()
      ? `${clean}\n\nTarget selection:\n"""\n${selectedText.slice(0, 4000)}\n"""`
      : clean;

    let thoughtRecorded = false;

    try {
      const res = await streamGeminiResponse({
        prompt: userPayload,
        systemInstruction: ctx.systemInstruction,
        history: ctx.history,
        previousInteractionId: ctx.previousInteractionId || undefined,
        model,
        signal: ac.signal,
        onThought: (_d, fullThought) => {
          if (thoughtStartRef.current === null) {
            thoughtStartRef.current = performance.now();
            setThoughtOpen(true);
          }
          setThought(fullThought);
        },
        onDelta: (_d, full) => {
          if (thoughtStartRef.current !== null && !thoughtRecorded) {
            thoughtRecorded = true;
            setThoughtMs(Math.max(200, Math.round(performance.now() - thoughtStartRef.current)));
          }
          setOutput(full);
        },
      });
      if (thoughtStartRef.current !== null) {
        setThoughtMs((prev) =>
          prev ?? Math.max(200, Math.round(performance.now() - thoughtStartRef.current!))
        );
      }
      const finalReply = res.text || "(No response returned)";
      if (!res.text) setOutput(finalReply);
      if (res.text) {
        recordRoomAiTurn(ydoc, {
          userPrompt: clean,
          aiReply: res.text,
          source: "doc",
          interactionId: res.interactionId,
        });
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setErrorMsg(err instanceof Error ? err.message : "Nebula request failed.");
      }
    } finally {
      setStreaming(false);
    }
  };

  const presets = selectedText.trim() ? SELECTION_PRESETS : DOC_PRESETS;

  return (
    <div className="ws-gemini-bar" role="region" aria-label="Nebula Writing Assistant">
      <div className="ws-gemini-head">
        <div className="ws-gemini-title-row">
          <span className={`ws-ai-badge ${streaming ? "is-hue-active" : ""}`}>
            <NebulaLogoIcon size={12} />
            <span>NEBULA DOCS</span>
          </span>
          <span className="ws-context-pill" title="Contextualized with live Document, Spatial Board, Chat & Session Memory">
            DOC · BOARD · CHAT · MEMORY
          </span>
          {selectedText.trim() && (
            <span className="ws-mono-meta">SELECTION ({selectedText.trim().length} CHARS)</span>
          )}
        </div>

        <div className="ws-gemini-head-actions">
          <select
            className="ws-gemini-model-sel"
            value={model}
            aria-label="Nebula model"
            onChange={(e) => {
              const next = e.target.value as GeminiModelId;
              setModel(next);
              saveGeminiModel(next);
            }}
          >
            {GEMINI_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="ws-icon-btn"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            aria-label="Close Nebula Assistant"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      <div className="ws-gemini-presets">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            className="ws-ctx-btn"
            disabled={streaming}
            onClick={() => {
              setPrompt(p.label);
              void runPrompt(p.prompt);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      <form
        className="ws-gemini-prompt-row"
        onSubmit={(e) => {
          e.preventDefault();
          void runPrompt(prompt);
        }}
      >
        <input
          type="text"
          className="ws-find-input"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={
            selectedText.trim()
              ? "Ask Nebula how to transform selected text..."
              : "Ask Nebula using live Doc, Board, Chat & session memory..."
          }
          aria-label="Nebula document prompt"
        />
        {streaming ? (
          <button
            type="button"
            className="ws-ctx-btn is-danger"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="ws-ctx-btn is-active"
            disabled={!prompt.trim()}
          >
            Generate
          </button>
        )}
      </form>

      {errorMsg && <div className="ws-gemini-error">{errorMsg}</div>}

      {(thought || (streaming && !output)) && (
        <div className={`ws-thinking-box ${streaming && !output ? "is-streaming" : ""}`}>
          <button
            type="button"
            className="ws-thinking-toggle"
            onClick={() => setThoughtOpen((v) => !v)}
            aria-expanded={thoughtOpen}
          >
            <NebulaOrbIndicator
              active={streaming && !output}
              mode="reasoning"
              size={17}
              label={streaming && !output ? "Nebula thinking" : undefined}
            />
            <span className={`ws-thinking-label ${streaming && !output ? "is-hue-active" : ""}`}>
              <TextMorph
                text={
                  streaming && !output
                    ? "Thinking..."
                    : thoughtMs
                      ? `Thought for ${(thoughtMs / 1000).toFixed(1)}s`
                      : "Thinking trace"
                }
              />
            </span>
            <FlipChevron open={thoughtOpen} size={12} className="ws-thinking-caret" />
          </button>
          {thoughtOpen && thought && (
            <ReasoningScroll html={markdownToRichHtml(thought)} streaming={streaming && !output} />
          )}
        </div>
      )}

      {(output || streaming) && (
        <div className="ws-gemini-output-wrap">
          {output ? (
            <div
              className="ws-gemini-output ws-rich-output"
              dangerouslySetInnerHTML={{ __html: markdownToRichHtml(output) }}
            />
          ) : (
            <div className="ws-gemini-output">
              <p>{thought ? "Drafting response..." : "Generating..."}</p>
            </div>
          )}
          {!streaming && output && (
            <div className="ws-gemini-output-actions">
              {selectedText.trim() && !readOnly && (
                <button
                  type="button"
                  className="ws-ctx-btn is-active"
                  onClick={() => {
                    onReplaceSelection(output);
                    setOutput("");
                  }}
                >
                  Replace selection
                </button>
              )}
              {!readOnly && (
                <>
                  <button
                    type="button"
                    className="ws-ctx-btn"
                    onClick={() => {
                      onInsertAtCursor(output);
                      setOutput("");
                    }}
                  >
                    Insert at cursor
                  </button>
                  <button
                    type="button"
                    className="ws-ctx-btn"
                    onClick={() => {
                      onInsertAsSuggestion(output);
                      setOutput("");
                    }}
                  >
                    Insert as suggestion
                  </button>
                </>
              )}
              <button
                type="button"
                className={`ws-ctx-btn ws-ctx-copy-btn ${copyState === "done" ? "is-active" : ""}`}
                onClick={async () => {
                  try {
                    setCopyState("loading");
                    await navigator.clipboard.writeText(output);
                    window.setTimeout(() => {
                      setCopyState("done");
                      window.setTimeout(() => setCopyState("idle"), 1600);
                    }, 150);
                  } catch {
                    setCopyState("idle");
                  }
                }}
              >
                <RingCheck state={copyState} size={12} />
                <TextMorph text={copyState === "done" ? "Copied" : "Copy"} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
