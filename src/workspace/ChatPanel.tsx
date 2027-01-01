import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { generateBoardDrawing, isBoardDrawPrompt } from "./board-ai.ts";
import { CloseIcon, MicOffIcon, NebulaLogoIcon, VoiceIcon } from "./doc-icons.tsx";
import type { ChatExportEntry } from "./export-import.ts";
import { streamGeminiResponse } from "./gemini-client.ts";
import { markdownToRichHtml } from "./markdown-render.ts";
import { FlipChevron, ReasoningScroll, TextMorph } from "./motion-primitives.tsx";
import { NebulaOrbIndicator } from "./NebulaOrbIndicator.tsx";
import { buildRoomContextPacket, recordRoomAiTurn } from "./room-context.ts";
import type { PeerPresence } from "./sync-client.ts";
import type { VoiceState } from "./voice-engine.ts";

export interface ChatMessage extends ChatExportEntry {
  replyTo?: { sender: string; text: string };
  isAi?: boolean;
  isError?: boolean;
  model?: string;
  thought?: string;
  thoughtMs?: number;
  drewOnBoard?: boolean;
}

interface ChatPanelProps {
  ydoc: Y.Doc;
  whenSynced?: Promise<unknown>;
  planetTitle: string;
  callsign: string;
  onCallsignChange: (next: string) => void;
  collapsed: boolean;
  onUnreadChange: (count: number) => void;
  voice?: VoiceState | null;
  peers?: PeerPresence[];
  onJoinVoice?: () => void;
  onToggleMute?: () => void;
  onLeaveVoice?: () => void;
  onUnlockVoiceAudio?: () => void;
  getDocContext?: () => string;
  getBoardContext?: () => unknown[];
  onInsertAiIntoDoc?: (text: string) => void;
  onDrawOnBoard?: (elements: unknown[]) => void;
  onFocusBoard?: () => void;
  onAiStreamingChange?: (streaming: boolean) => void;
  docReadOnly?: boolean;
  boardReadOnly?: boolean;
  readOnly?: boolean;
}

// Guard so switching layouts or re-mounting never emits duplicate join logs per room session
const loggedJoinDocs = new WeakSet<Y.Doc>();

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|@[a-zA-Z0-9_-]{2,24})/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("@") && part.length > 2) {
      const isNebula = /^@(nebula|gemini)$/i.test(part);
      return (
        <span key={idx} className={`ws-chat-mention ${isNebula ? "is-nebula" : ""}`}>
          {part}
        </span>
      );
    }
    return part;
  });
}

export function ChatPanel({
  ydoc,
  whenSynced,
  planetTitle,
  callsign,
  onCallsignChange,
  collapsed,
  onUnreadChange,
  voice,
  peers = [],
  onJoinVoice,
  onToggleMute,
  onLeaveVoice,
  onUnlockVoiceAudio,
  getDocContext,
  getBoardContext,
  onInsertAiIntoDoc,
  onDrawOnBoard,
  onFocusBoard,
  onAiStreamingChange,
  docReadOnly = false,
  boardReadOnly = false,
  readOnly = false,
}: ChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(callsign);

  const [geminiActive, setGeminiActive] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStart, setMentionStart] = useState<number>(-1);
  const [mentionIndex, setMentionIndex] = useState<number>(0);
  const chatInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onAiStreamingChange?.(aiBusy);
    return () => {
      if (aiBusy) onAiStreamingChange?.(false);
    };
  }, [aiBusy, onAiStreamingChange]);

  const listRef = useRef<HTMLDivElement | null>(null);
  const unreadRef = useRef(0);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const callsignRef = useRef(callsign);
  callsignRef.current = callsign;

  useEffect(() => {
    setNameDraft(callsign);
  }, [callsign]);

  useEffect(() => {
    if (!collapsed) {
      unreadRef.current = 0;
      onUnreadChange(0);
    }
  }, [collapsed, onUnreadChange]);

  useEffect(() => {
    let active = true;
    const arr = ydoc.getArray<ChatMessage>("chat");
    let prevLen = arr.length;

    const sync = (): void => {
      const next = arr.toArray();
      setMessages(next);
      if (collapsedRef.current && next.length > prevLen) {
        unreadRef.current += next.length - prevLen;
        onUnreadChange(unreadRef.current);
      }
      prevLen = next.length;
    };

    sync();
    arr.observe(sync);

    const recordJoinOnce = async (): Promise<void> => {
      if (whenSynced) {
        try {
          await whenSynced;
        } catch {
          // ignore
        }
      }
      if (!active || readOnly || loggedJoinDocs.has(ydoc)) return;
      loggedJoinDocs.add(ydoc);

      const joinLine = `${callsignRef.current.toUpperCase()} JOINED ORBIT`;
      const existing = arr.toArray();
      const meta = ydoc.getMap("meta");
      const joinKey = `joined:${callsignRef.current.toLowerCase()}`;
      const alreadyLogged =
        Boolean(meta.get(joinKey)) ||
        existing.some((m) => m.system && m.text === joinLine);

      if (!alreadyLogged) {
        ydoc.transact(() => {
          meta.set(joinKey, true);
          arr.push([
            {
              id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              sender: "SYSTEM",
              text: joinLine,
              ts: Date.now(),
              system: true,
            },
          ]);
        });
      }
    };

    void recordJoinOnce();

    return () => {
      active = false;
      arr.unobserve(sync);
    };
  }, [ydoc, whenSynced, readOnly, onUnreadChange]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const askGeminiInChat = async (aiPrompt: string): Promise<void> => {
    if (!aiPrompt || aiBusy) return;
    setAiBusy(true);
    const arr = ydoc.getArray<ChatMessage>("chat");
    const aiMsgId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const updateAiMessage = (
      nextText: string,
      isError = false,
      nextThought?: string,
      nextThoughtMs?: number,
      drewOnBoard?: boolean
    ): void => {
      const items = arr.toArray();
      const idx = items.findIndex((m) => m.id === aiMsgId);
      if (idx === -1) return;
      const updated: ChatMessage = {
        ...items[idx],
        text: nextText,
        isError,
        ...(nextThought !== undefined ? { thought: nextThought } : {}),
        ...(nextThoughtMs !== undefined ? { thoughtMs: nextThoughtMs } : {}),
        ...(drewOnBoard !== undefined ? { drewOnBoard } : {}),
      };
      ydoc.transact(() => {
        arr.delete(idx, 1);
        arr.insert(idx, [updated]);
      });
    };

    const wantsBoardDraw = isBoardDrawPrompt(aiPrompt) && Boolean(onDrawOnBoard) && !boardReadOnly;

    arr.push([
      {
        id: aiMsgId,
        sender: "Nebula",
        text: wantsBoardDraw ? "Drawing on Spatial Board..." : "Thinking...",
        ts: Date.now(),
        isAi: true,
        model: "nebula",
      },
    ]);

    let lastFlush = 0;
    let latestThought = "";
    let latestText = wantsBoardDraw ? "Drawing on Spatial Board..." : "Thinking...";
    let thoughtStartedAt: number | null = null;
    let recordedThoughtMs: number | undefined;

    if (wantsBoardDraw && onDrawOnBoard) {
      try {
        const res = await generateBoardDrawing({
          prompt: aiPrompt,
          ydoc,
          planetTitle,
          existingElements: getBoardContext?.() || [],
          docText: getDocContext?.() || "",
          placement: "append",
          onThought: (_d, fullThought) => {
            if (thoughtStartedAt === null) {
              thoughtStartedAt = performance.now();
              setExpandedThoughts((prev) => ({ ...prev, [aiMsgId]: true }));
            }
            latestThought = fullThought;
            const now = Date.now();
            if (now - lastFlush >= 110) {
              lastFlush = now;
              updateAiMessage(latestText, false, latestThought);
            }
          },
        });
        onDrawOnBoard(res.elements);
        const detail =
          res.mode === "graph"
            ? `${res.nodeCount} nodes, ${res.edgeCount} connections`
            : `${res.nodeCount} elements`;
        const replyMarkdown = `Drew **${res.title}** on the Spatial Board (${detail}).\n\n${res.summary}`;
        updateAiMessage(
          replyMarkdown,
          false,
          res.thought || latestThought || undefined,
          res.thoughtMs ?? recordedThoughtMs,
          true
        );
        if (res.thought || latestThought) {
          setExpandedThoughts((prev) => ({ ...prev, [aiMsgId]: false }));
        }
      } catch (err) {
        updateAiMessage(
          `Nebula drawing error: ${err instanceof Error ? err.message : "Could not draw on board."}`,
          true,
          latestThought || undefined,
          recordedThoughtMs
        );
      } finally {
        setAiBusy(false);
      }
      return;
    }

    const ctx = buildRoomContextPacket({
      ydoc,
      planetTitle,
      docText: getDocContext?.() || "",
      boardElements: getBoardContext?.() || [],
      surface: "chat",
    });

    try {
      const res = await streamGeminiResponse({
        prompt: aiPrompt,
        systemInstruction: ctx.systemInstruction,
        history: ctx.history,
        previousInteractionId: ctx.previousInteractionId || undefined,
        onThought: (_d, fullThought) => {
          if (thoughtStartedAt === null) {
            thoughtStartedAt = performance.now();
            setExpandedThoughts((prev) => ({ ...prev, [aiMsgId]: true }));
          }
          latestThought = fullThought;
          const now = Date.now();
          if (now - lastFlush >= 110) {
            lastFlush = now;
            updateAiMessage(latestText, false, latestThought);
          }
        },
        onDelta: (_delta, full) => {
          latestText = full || "...";
          if (thoughtStartedAt !== null && recordedThoughtMs === undefined) {
            recordedThoughtMs = Math.max(200, Math.round(performance.now() - thoughtStartedAt));
          }
          const now = Date.now();
          if (now - lastFlush >= 110) {
            lastFlush = now;
            updateAiMessage(latestText, false, latestThought || undefined, recordedThoughtMs);
          }
        },
      });
      const finalText = res.text || "(No response returned)";
      if (thoughtStartedAt !== null && recordedThoughtMs === undefined) {
        recordedThoughtMs = Math.max(200, Math.round(performance.now() - thoughtStartedAt));
      }
      updateAiMessage(
        finalText,
        false,
        res.thought || latestThought || undefined,
        recordedThoughtMs
      );
      if (res.thought || latestThought) {
        setExpandedThoughts((prev) => ({ ...prev, [aiMsgId]: false }));
      }
      if (res.text) {
        recordRoomAiTurn(ydoc, {
          userPrompt: aiPrompt,
          aiReply: res.text,
          source: "chat",
          interactionId: res.interactionId,
        });
      }
    } catch (err) {
      updateAiMessage(
        `Nebula error: ${err instanceof Error ? err.message : "Request failed."}`,
        true,
        latestThought || undefined,
        recordedThoughtMs
      );
    } finally {
      setAiBusy(false);
    }
  };

  const sendMessage = (e: React.FormEvent): void => {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean || readOnly) return;

    const startsWithAtNebula = /^@(nebula|gemini)\b/i.test(clean);
    const shouldAskGemini = geminiActive || startsWithAtNebula;
    const aiPrompt = startsWithAtNebula ? clean.replace(/^@(nebula|gemini)\s*/i, "").trim() : clean;

    const arr = ydoc.getArray<ChatMessage>("chat");
    arr.push([
      {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sender: callsign,
        text: clean,
        ts: Date.now(),
        replyTo: replyTarget
          ? { sender: replyTarget.sender, text: replyTarget.text.slice(0, 72) }
          : undefined,
      },
    ]);
    setDraft("");
    setReplyTarget(null);

    if (shouldAskGemini && aiPrompt) {
      void askGeminiInChat(aiPrompt);
    }
  };

  const commitName = (): void => {
    setEditingName(false);
    const clean = nameDraft.trim();
    if (clean && clean !== callsign) {
      onCallsignChange(clean);
    }
  };

  const mentionCandidates = (() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const list: Array<{ handle: string; label: string; meta: string; isAi?: boolean; inVoice?: boolean }> = [
      { handle: "nebula", label: "Nebula", meta: "AI · Doc, Board & Chat", isAi: true },
    ];
    const seen = new Set<string>(["nebula"]);
    for (const p of peers) {
      const clean = (p.callsign || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        handle: clean,
        label: clean,
        meta: clean === callsign ? "You" : p.inVoice ? "In voice" : "In room",
        inVoice: p.inVoice,
      });
    }
    return list.filter(
      (item) => !q || item.handle.toLowerCase().includes(q) || item.label.toLowerCase().includes(q)
    );
  })();

  const syncMentionState = (value: string, caret: number | null): void => {
    const pos = caret ?? value.length;
    const before = value.slice(0, pos);
    const match = before.match(/(?:^|\s)@([a-zA-Z0-9_-]{0,24})$/);
    if (match) {
      setMentionQuery(match[1]);
      setMentionStart(pos - match[1].length - 1);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
      setMentionStart(-1);
    }
  };

  const applyMentionSelection = (handle: string): void => {
    const input = chatInputRef.current;
    const caret = input?.selectionStart ?? draft.length;
    const start = mentionStart >= 0 ? mentionStart : draft.lastIndexOf("@");
    if (start < 0) return;
    const nextText = `${draft.slice(0, start)}@${handle} ${draft.slice(caret)}`;
    setDraft(nextText);
    setMentionQuery(null);
    setMentionStart(-1);
    window.requestAnimationFrame(() => {
      if (!input) return;
      input.focus();
      const nextCaret = start + handle.length + 2;
      input.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const voicePeers = peers.filter((p) => p.inVoice);

  return (
    <div className="ws-panel-inner ws-chat-shell">
      <div className="ws-chat-head">
        <span className="ws-mono-meta">ROOM CHAT</span>

        <div className="ws-chat-head-actions">
          {!voice?.joined ? (
            <button
              type="button"
              className="ws-voice-join-btn"
              onClick={onJoinVoice}
              title="Join WebRTC room voice"
            >
              <VoiceIcon size={12} />
              <span>Voice</span>
            </button>
          ) : (
            <div className="ws-voice-inline-group">
              <button
                type="button"
                className={`ws-voice-join-btn is-util-active ${voice.speaking ? "is-speaking" : ""} ${voice.muted || voice.forceMuted ? "is-muted" : ""}`}
                onClick={onToggleMute}
                disabled={voice.forceMuted}
                title={
                  voice.forceMuted
                    ? "Microphone muted by Planet Captain"
                    : "Toggle microphone (Shortcut: M)"
                }
              >
                <span className="ws-active-dot" aria-hidden="true" />
                {voice.muted || voice.forceMuted ? <MicOffIcon size={12} /> : <VoiceIcon size={12} />}
                <span>
                  {voice.forceMuted
                    ? "Cap Muted"
                    : voice.listenOnly
                      ? "Listen"
                      : voice.muted
                        ? "Muted"
                        : "Live"}
                </span>
              </button>
              <button
                type="button"
                className="ws-icon-btn"
                onClick={onLeaveVoice}
                title="Leave voice call"
                aria-label="Leave voice call"
              >
                <CloseIcon size={12} />
              </button>
            </div>
          )}

          {editingName ? (
            <input
              type="text"
              className="ws-callsign-input"
              value={nameDraft}
              maxLength={24}
              autoFocus
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitName();
                if (e.key === "Escape") {
                  setNameDraft(callsign);
                  setEditingName(false);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="ws-callsign-chip"
              title="Click to edit your orbital callsign"
              onClick={() => setEditingName(true)}
            >
              {callsign}
            </button>
          )}
        </div>
      </div>

      {/* Connected Voice Bar merged cleanly inside Room Chat */}
      {voice?.joined && (
        <div className="ws-chat-voice-bar">
          <div className="ws-voice-bar-peers">
            <span className="ws-active-dot" aria-hidden="true" />
            <span className="ws-mono-meta">
              VOICE · {Math.max(1, voicePeers.length)} IN CALL
            </span>
            {voicePeers.slice(0, 3).map((p) => (
              <span
                key={p.peerId}
                className={`ws-voice-chip ${p.speaking ? "is-speaking" : ""}`}
              >
                {p.callsign}
              </span>
            ))}
          </div>
          {voice.autoplayBlocked && (
            <button type="button" className="ws-ctx-btn" onClick={onUnlockVoiceAudio}>
              Enable Audio
            </button>
          )}
        </div>
      )}

      <div className="ws-chat-messages" ref={listRef}>
        {messages.length === 0 ? (
          <p className="ws-chat-empty">
            No messages yet. Ephemeral by default. Type <code>@nebula</code> to ask Nebula.
          </p>
        ) : (
          messages.map((m) =>
            m.system ? (
              <div key={m.id} className="ws-chat-system">
                {m.text}
              </div>
            ) : (
              <div key={m.id} className={`ws-chat-item ${m.isAi ? "is-ai" : ""}`}>
                {m.replyTo && (
                  <div className="ws-chat-reply-quote">
                    <span>{m.replyTo.sender}:</span> {m.replyTo.text}
                  </div>
                )}
                <div className="ws-chat-meta-row">
                  {m.isAi ? (
                    <span
                      className={`ws-chat-nebula-id ${
                        m.text === "Thinking..." || m.text === "Drawing on Spatial Board..."
                          ? "is-working"
                          : ""
                      }`}
                    >
                      <NebulaLogoIcon size={13} />
                      <span>Nebula</span>
                    </span>
                  ) : (
                    <span className="ws-chat-sender">{m.sender}</span>
                  )}
                  <span className="ws-chat-time">
                    {new Date(m.ts).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  {!readOnly && (
                    <button
                      type="button"
                      className="ws-chat-reply-btn"
                      onClick={() => setReplyTarget(m)}
                    >
                      Reply
                    </button>
                  )}
                </div>
                {m.isAi &&
                  (m.thought ||
                    m.text === "Thinking..." ||
                    m.text === "Drawing on Spatial Board...") && (
                  <div
                    className={`ws-thinking-box is-compact ${
                      m.text === "Thinking..." || m.text === "Drawing on Spatial Board..."
                        ? "is-streaming"
                        : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="ws-thinking-toggle"
                      onClick={() =>
                        setExpandedThoughts((prev) => ({
                          ...prev,
                          [m.id]: !prev[m.id],
                        }))
                      }
                      aria-expanded={Boolean(expandedThoughts[m.id])}
                    >
                      <NebulaOrbIndicator
                        active={
                          m.text === "Thinking..." || m.text === "Drawing on Spatial Board..."
                        }
                        mode={m.text === "Drawing on Spatial Board..." ? "working" : "reasoning"}
                        size={17}
                        label={
                          m.text === "Drawing on Spatial Board..."
                            ? "Nebula designing diagram"
                            : m.text === "Thinking..."
                              ? "Nebula thinking"
                              : undefined
                        }
                      />
                      <span
                        className={`ws-thinking-label ${
                          m.text === "Thinking..." || m.text === "Drawing on Spatial Board..."
                            ? "is-hue-active"
                            : ""
                        }`}
                      >
                        <TextMorph
                          text={
                            m.text === "Drawing on Spatial Board..."
                              ? "Designing diagram..."
                              : m.text === "Thinking..."
                                ? "Thinking..."
                                : m.thoughtMs
                                  ? `Thought for ${(m.thoughtMs / 1000).toFixed(1)}s`
                                  : "Thinking trace"
                          }
                        />
                      </span>
                      {m.thought && (
                        <FlipChevron
                          open={Boolean(expandedThoughts[m.id])}
                          size={11}
                          className="ws-thinking-caret"
                        />
                      )}
                    </button>
                    {expandedThoughts[m.id] && m.thought && (
                      <ReasoningScroll
                        html={markdownToRichHtml(m.thought)}
                        streaming={
                          m.text === "Thinking..." || m.text === "Drawing on Spatial Board..."
                        }
                      />
                    )}
                  </div>
                )}
                {m.isAi || m.text.includes("\n") ? (
                  <div
                    className="ws-chat-body ws-rich-output"
                    dangerouslySetInnerHTML={{ __html: markdownToRichHtml(m.text) }}
                  />
                ) : (
                  <div className="ws-chat-body">{renderInlineMarkdown(m.text)}</div>
                )}
                {m.isAi &&
                  !m.isError &&
                  m.text !== "Thinking..." &&
                  m.text !== "Drawing on Spatial Board..." &&
                  ((onInsertAiIntoDoc && !docReadOnly) || (m.drewOnBoard && onFocusBoard)) && (
                    <div className="ws-chat-ai-actions">
                      {m.drewOnBoard && onFocusBoard && (
                        <button
                          type="button"
                          className="ws-chat-insert-btn is-board-link"
                          onClick={onFocusBoard}
                        >
                          View on Board &rarr;
                        </button>
                      )}
                      {onInsertAiIntoDoc && !docReadOnly && !m.drewOnBoard && (
                        <button
                          type="button"
                          className="ws-chat-insert-btn"
                          onClick={() => onInsertAiIntoDoc(m.text)}
                        >
                          &rarr; Insert to Doc
                        </button>
                      )}
                    </div>
                  )}
              </div>
            )
          )
        )}
      </div>

      {replyTarget && (
        <div className="ws-chat-reply-banner">
          <span>Replying to {replyTarget.sender}</span>
          <button type="button" onClick={() => setReplyTarget(null)} aria-label="Cancel reply">
            ×
          </button>
        </div>
      )}

      {mentionQuery !== null && mentionCandidates.length > 0 && !readOnly && (
        <div className="ws-mention-menu" role="listbox" aria-label="Mention Nebula or participant">
          {mentionCandidates.map((item, idx) => (
            <button
              key={item.handle}
              type="button"
              role="option"
              aria-selected={idx === mentionIndex}
              className={`ws-mention-item ${idx === mentionIndex ? "is-selected" : ""} ${
                item.isAi ? "is-ai" : ""
              }`}
              onMouseDown={(e) => {
                e.preventDefault();
                applyMentionSelection(item.handle);
              }}
            >
              <span className="ws-mention-icon" aria-hidden="true">
                {item.isAi ? (
                  <NebulaLogoIcon size={13} />
                ) : (
                  <span className={`ws-mention-dot ${item.inVoice ? "is-voice" : ""}`} />
                )}
              </span>
              <span className="ws-mention-label">@{item.label}</span>
              <span className="ws-mention-meta">{item.meta}</span>
            </button>
          ))}
        </div>
      )}

      <form className="ws-chat-form" onSubmit={sendMessage}>
        <button
          type="button"
          className={`ws-chat-ai-toggle ${geminiActive ? "is-active" : ""}`}
          disabled={readOnly || aiBusy}
          onClick={() => setGeminiActive((v) => !v)}
          title={
            geminiActive
              ? "Nebula mode on (Doc, Board, Chat context). Click to send normal chat"
              : "Ask Nebula directly (aware of Doc, Board & Chat)"
          }
          aria-pressed={geminiActive}
        >
          <NebulaLogoIcon size={13} />
        </button>
        <input
          ref={chatInputRef}
          type="text"
          className="ws-chat-input"
          placeholder={
            readOnly
              ? "Read-only published snapshot"
              : geminiActive
                ? "Ask Nebula (Doc + Board + Chat aware)..."
                : "Message room or type @ to mention..."
          }
          value={draft}
          disabled={readOnly}
          onChange={(e) => {
            setDraft(e.target.value);
            syncMentionState(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={(e) => {
            if (mentionQuery !== null && mentionCandidates.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                const picked = mentionCandidates[mentionIndex] || mentionCandidates[0];
                if (picked) applyMentionSelection(picked.handle);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionQuery(null);
                setMentionStart(-1);
                return;
              }
            }
          }}
          onBlur={() => {
            window.setTimeout(() => {
              setMentionQuery(null);
              setMentionStart(-1);
            }, 120);
          }}
        />
        <button type="submit" className="ws-chat-send-btn" disabled={readOnly || !draft.trim()}>
          {geminiActive ? "Ask" : "Send"}
        </button>
      </form>
    </div>
  );
}
