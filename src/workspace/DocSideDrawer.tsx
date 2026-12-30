import { useState } from "react";
import { CheckIcon, CloseIcon, CommentIcon, HistoryIcon, SuggestIcon } from "./doc-icons.tsx";

export type DocDrawerTab = "comments" | "suggestions" | "history" | null;

export interface DocCommentReply {
  id: string;
  author: string;
  text: string;
  createdAt: number;
}

export interface DocCommentThread {
  id: string;
  quote: string;
  author: string;
  text: string;
  createdAt: number;
  resolved: boolean;
  replies: DocCommentReply[];
}

export interface DocSuggestionEntry {
  sugId: string;
  kind: "insert" | "delete";
  author: string;
  text: string;
  from: number;
  to: number;
}

export interface DocVersionSnapshot {
  id: string;
  label: string;
  author: string;
  createdAt: number;
  html: string;
  words: number;
}

interface DocSideDrawerProps {
  tab: DocDrawerTab;
  readOnly: boolean;
  comments: DocCommentThread[];
  pendingQuote: string;
  focusedCommentId: string | null;
  suggestions: DocSuggestionEntry[];
  versions: DocVersionSnapshot[];
  onSwitchTab: (tab: DocDrawerTab) => void;
  onAddComment: (text: string) => void;
  onCancelPendingComment: () => void;
  onReplyComment: (commentId: string, text: string) => void;
  onToggleResolveComment: (commentId: string) => void;
  onDeleteComment: (commentId: string) => void;
  onFocusCommentInDoc: (commentId: string) => void;
  onAcceptSuggestion: (sugId: string) => void;
  onRejectSuggestion: (sugId: string) => void;
  onAcceptAllSuggestions: () => void;
  onRejectAllSuggestions: () => void;
  onSaveVersion: (label: string) => void;
  onRestoreVersion: (version: DocVersionSnapshot) => void;
}

function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function DocSideDrawer({
  tab,
  readOnly,
  comments,
  pendingQuote,
  focusedCommentId,
  suggestions,
  versions,
  onSwitchTab,
  onAddComment,
  onCancelPendingComment,
  onReplyComment,
  onToggleResolveComment,
  onDeleteComment,
  onFocusCommentInDoc,
  onAcceptSuggestion,
  onRejectSuggestion,
  onAcceptAllSuggestions,
  onRejectAllSuggestions,
  onSaveVersion,
  onRestoreVersion,
}: DocSideDrawerProps) {
  const [commentDraft, setCommentDraft] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [versionLabel, setVersionLabel] = useState("");
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  if (!tab) return null;

  const openComments = comments.filter((c) => !c.resolved);
  const resolvedComments = comments.filter((c) => c.resolved);
  const displayedComments = showResolved ? comments : openComments;

  return (
    <aside className="ws-doc-side-drawer" aria-label="Document Collaboration Drawer">
      <div className="ws-drawer-tabs">
        <button
          type="button"
          className={`ws-drawer-tab ${tab === "comments" ? "is-active" : ""}`}
          onClick={() => onSwitchTab("comments")}
        >
          <CommentIcon size={12} />
          <span>Comments ({openComments.length})</span>
        </button>
        <button
          type="button"
          className={`ws-drawer-tab ${tab === "suggestions" ? "is-active" : ""}`}
          onClick={() => onSwitchTab("suggestions")}
        >
          <SuggestIcon size={12} />
          <span>Edits ({suggestions.length})</span>
        </button>
        <button
          type="button"
          className={`ws-drawer-tab ${tab === "history" ? "is-active" : ""}`}
          onClick={() => onSwitchTab("history")}
        >
          <HistoryIcon size={12} />
          <span>History</span>
        </button>
        <button
          type="button"
          className="ws-icon-btn"
          onClick={() => onSwitchTab(null)}
          aria-label="Close drawer"
        >
          <CloseIcon size={13} />
        </button>
      </div>

      <div className="ws-drawer-body">
        {tab === "comments" && (
          <div className="ws-drawer-stack">
            {pendingQuote && !readOnly && (
              <form
                className="ws-comment-composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!commentDraft.trim()) return;
                  onAddComment(commentDraft.trim());
                  setCommentDraft("");
                }}
              >
                <div className="ws-comment-quote">&ldquo;{pendingQuote.slice(0, 90)}&rdquo;</div>
                <textarea
                  className="ws-comment-textarea"
                  rows={2}
                  value={commentDraft}
                  autoFocus
                  onChange={(e) => setCommentDraft(e.target.value)}
                  placeholder="Add comment for crew..."
                />
                <div className="ws-pop-form-actions">
                  <button
                    type="button"
                    className="ws-ctx-btn"
                    onClick={() => {
                      setCommentDraft("");
                      onCancelPendingComment();
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="ws-ctx-btn is-active"
                    disabled={!commentDraft.trim()}
                  >
                    Comment
                  </button>
                </div>
              </form>
            )}

            <div className="ws-drawer-subhead">
              <span>{openComments.length} open</span>
              {resolvedComments.length > 0 && (
                <button
                  type="button"
                  className="ws-ctx-btn"
                  onClick={() => setShowResolved((v) => !v)}
                >
                  {showResolved ? "Hide resolved" : `Show resolved (${resolvedComments.length})`}
                </button>
              )}
            </div>

            {displayedComments.length === 0 ? (
              <p className="ws-outline-empty">
                Select text in the document and click the Comment icon to start a thread.
              </p>
            ) : (
              displayedComments.map((c) => (
                <div
                  key={c.id}
                  className={`ws-comment-card ${c.resolved ? "is-resolved" : ""} ${
                    focusedCommentId === c.id ? "is-focused" : ""
                  }`}
                >
                  <div className="ws-comment-head">
                    <button
                      type="button"
                      className="ws-comment-quote-btn"
                      onClick={() => onFocusCommentInDoc(c.id)}
                      title="Jump to highlighted text"
                    >
                      &ldquo;{c.quote.slice(0, 68)}&rdquo;
                    </button>
                    <div className="ws-comment-actions">
                      {!readOnly && (
                        <button
                          type="button"
                          className="ws-ctx-btn"
                          onClick={() => onToggleResolveComment(c.id)}
                          title={c.resolved ? "Reopen thread" : "Resolve thread"}
                        >
                          <CheckIcon size={11} />
                        </button>
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          className="ws-ctx-btn is-danger"
                          onClick={() => onDeleteComment(c.id)}
                          title="Delete thread"
                        >
                          <CloseIcon size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="ws-comment-meta">
                    <span>{c.author}</span>
                    <span>{formatShortTime(c.createdAt)}</span>
                    {c.resolved && <span className="ws-crew-chip">RESOLVED</span>}
                  </div>
                  <p className="ws-comment-text">{c.text}</p>

                  {c.replies.map((r) => (
                    <div key={r.id} className="ws-comment-reply">
                      <div className="ws-comment-meta">
                        <span>{r.author}</span>
                        <span>{formatShortTime(r.createdAt)}</span>
                      </div>
                      <p className="ws-comment-text">{r.text}</p>
                    </div>
                  ))}

                  {!c.resolved && !readOnly && (
                    <form
                      className="ws-comment-reply-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const val = (replyDrafts[c.id] || "").trim();
                        if (!val) return;
                        onReplyComment(c.id, val);
                        setReplyDrafts((prev) => ({ ...prev, [c.id]: "" }));
                      }}
                    >
                      <input
                        type="text"
                        className="ws-find-input"
                        value={replyDrafts[c.id] || ""}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))
                        }
                        placeholder="Reply..."
                      />
                      <button
                        type="submit"
                        className="ws-ctx-btn"
                        disabled={!(replyDrafts[c.id] || "").trim()}
                      >
                        Send
                      </button>
                    </form>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === "suggestions" && (
          <div className="ws-drawer-stack">
            {suggestions.length > 0 && !readOnly && (
              <div className="ws-drawer-subhead">
                <span>{suggestions.length} pending edits</span>
                <div className="ws-pop-form-actions">
                  <button type="button" className="ws-ctx-btn is-active" onClick={onAcceptAllSuggestions}>
                    Accept all
                  </button>
                  <button type="button" className="ws-ctx-btn is-danger" onClick={onRejectAllSuggestions}>
                    Reject all
                  </button>
                </div>
              </div>
            )}

            {suggestions.length === 0 ? (
              <p className="ws-outline-empty">
                Switch mode to <strong>Suggesting</strong> to propose tracked insertions and deletions.
              </p>
            ) : (
              suggestions.map((s) => (
                <div key={`${s.sugId}-${s.from}`} className="ws-comment-card">
                  <div className="ws-comment-meta">
                    <span>{s.author}</span>
                    <span className={`ws-crew-chip ${s.kind === "delete" ? "is-restricted" : "is-view-only"}`}>
                      {s.kind === "insert" ? "ADD" : "REMOVE"}
                    </span>
                  </div>
                  <div className={`ws-sug-preview ${s.kind === "delete" ? "is-del" : "is-ins"}`}>
                    {s.text}
                  </div>
                  {!readOnly && (
                    <div className="ws-pop-form-actions">
                      <button
                        type="button"
                        className="ws-ctx-btn is-danger"
                        onClick={() => onRejectSuggestion(s.sugId)}
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        className="ws-ctx-btn is-active"
                        onClick={() => onAcceptSuggestion(s.sugId)}
                      >
                        Accept
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === "history" && (
          <div className="ws-drawer-stack">
            {!readOnly && (
              <form
                className="ws-comment-reply-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  onSaveVersion(versionLabel.trim() || `Snapshot ${versions.length + 1}`);
                  setVersionLabel("");
                }}
              >
                <input
                  type="text"
                  className="ws-find-input"
                  value={versionLabel}
                  onChange={(e) => setVersionLabel(e.target.value)}
                  placeholder="Version name (optional)..."
                />
                <button type="submit" className="ws-ctx-btn is-active">
                  Save
                </button>
              </form>
            )}

            {versions.length === 0 ? (
              <p className="ws-outline-empty">
                No named versions saved yet. Click Save to checkpoint the current document.
              </p>
            ) : (
              versions.map((v) => {
                const confirming = confirmRestoreId === v.id;
                return (
                  <div key={v.id} className="ws-comment-card">
                    <div className="ws-comment-head">
                      <strong className="ws-version-title">{v.label}</strong>
                      {!readOnly && (
                        <button
                          type="button"
                          className={`ws-ctx-btn ${confirming ? "is-danger" : ""}`}
                          onClick={() => {
                            if (!confirming) {
                              setConfirmRestoreId(v.id);
                              return;
                            }
                            setConfirmRestoreId(null);
                            onRestoreVersion(v);
                          }}
                        >
                          {confirming ? "Confirm?" : "Restore"}
                        </button>
                      )}
                    </div>
                    <div className="ws-comment-meta">
                      <span>{v.author}</span>
                      <span>{formatShortTime(v.createdAt)}</span>
                      <span>{v.words} words</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
