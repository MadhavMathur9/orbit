import { useEffect, useState } from "react";
import { loginAccount, startOAuthFlow } from "../auth-client.ts";
import {
  clearAllLocalOrbitData,
  type PlanetCategory,
  type PlanetRecord,
  type PlanetVisibility,
} from "../planet-store.ts";
import { CategoryCombobox } from "./CategoryCombobox.tsx";
import type { ConnectionMode } from "./sync-client.ts";
import { buildMatrixCells } from "./qr-svg.ts";
import { OvershootSwitch, RingCheck, TextMorph } from "./motion-primitives.tsx";

export type WorkspaceModalKind = "privacy" | "share" | "save" | "publish" | null;

interface WorkspaceModalsProps {
  modal: WorkspaceModalKind;
  planet: PlanetRecord;
  connectionMode: ConnectionMode;
  signedInUser: string | null;
  onClose: () => void;
  onUpdatePlanet: (next: PlanetRecord) => void;
  onRegenerateInvite: () => void;
  onClaimAndSave: (ownerHandle: string, persistChat: boolean) => void;
  onSignInHandle: (handle: string) => void;
  onPublishPlanet: (opts: {
    title: string;
    summary: string;
    category: PlanetCategory;
    mode: "snapshot" | "live";
    includeDoc: boolean;
    includeBoard: boolean;
    includeChat: boolean;
  }) => void;
  onUnpublishPlanet: () => void;
  onDataCleared: () => void;
}

export function WorkspaceModals({
  modal,
  planet,
  connectionMode,
  signedInUser,
  onClose,
  onUpdatePlanet,
  onRegenerateInvite,
  onClaimAndSave,
  onSignInHandle,
  onPublishPlanet,
  onUnpublishPlanet,
  onDataCleared,
}: WorkspaceModalsProps) {
  const [inlineEmail, setInlineEmail] = useState("");
  const [inlinePassword, setInlinePassword] = useState("");
  const [inlineAuthBusy, setInlineAuthBusy] = useState(false);
  const [inlineAuthError, setInlineAuthError] = useState("");
  const [persistChat, setPersistChat] = useState(planet.persistChat);
  const [copyState, setCopyState] = useState<"idle" | "loading" | "done">("idle");

  // Publish form state (Chat explicitly FALSE by default — PRD Section 4.6)
  const [pubMode, setPubMode] = useState<"snapshot" | "live">(planet.published?.mode || "snapshot");
  const [pubDoc, setPubDoc] = useState(planet.published?.includeDoc ?? true);
  const [pubBoard, setPubBoard] = useState(planet.published?.includeBoard ?? true);
  const [pubChat, setPubChat] = useState(planet.published?.includeChat ?? false);
  const [pubTitle, setPubTitle] = useState(planet.title);
  const [pubSummary, setPubSummary] = useState(planet.published?.summary || planet.description);
  const [pubCategory, setPubCategory] = useState<PlanetCategory>(planet.category);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (modal === "publish") {
      setPubTitle(planet.title);
      setPubSummary(planet.published?.summary || planet.description);
      setPubCategory(planet.category);
      setPubMode(planet.published?.mode || "snapshot");
    }
  }, [modal, planet.title, planet.description, planet.category, planet.published]);

  if (!modal) return null;

  const inviteUrl = `${window.location.origin}/p/${planet.slug}?t=${planet.inviteToken}`;
  const matrix = buildMatrixCells(inviteUrl);
  const qrSize = matrix.length;

  const handleCopyInvite = async (): Promise<void> => {
    try {
      setCopyState("loading");
      await navigator.clipboard.writeText(inviteUrl);
      window.setTimeout(() => {
        setCopyState("done");
        window.setTimeout(() => setCopyState("idle"), 1600);
      }, 150);
    } catch {
      setCopyState("idle");
    }
  };

  const handleInlineAuth = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const identifier = inlineEmail.trim();
    const password = inlinePassword;
    if (!identifier || !password) {
      setInlineAuthError("Enter your email/@username and password.");
      return;
    }
    setInlineAuthBusy(true);
    setInlineAuthError("");
    try {
      const user = await loginAccount({ identifier, password });
      setInlineEmail("");
      setInlinePassword("");
      onSignInHandle(user.username);
    } catch (err) {
      setInlineAuthError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setInlineAuthBusy(false);
    }
  };

  const renderInlineAuthCard = (promptCopy: string) => (
    <form className="ws-inline-auth" onSubmit={(e) => void handleInlineAuth(e)}>
      <p className="ws-muted-copy">{promptCopy}</p>
      <div className="ws-inline-sso-row">
        <button
          type="button"
          className="ws-inline-sso-btn"
          onClick={() => startOAuthFlow("google", `/p/${planet.slug}`)}
        >
          Google
        </button>
        <button
          type="button"
          className="ws-inline-sso-btn"
          onClick={() => startOAuthFlow("github", `/p/${planet.slug}`)}
        >
          GitHub
        </button>
        <button
          type="button"
          className="ws-inline-sso-btn"
          onClick={() => startOAuthFlow("x", `/p/${planet.slug}`)}
        >
          Twitter
        </button>
      </div>
      <div className="ws-inline-auth-stack">
        <input
          type="text"
          className="ws-input"
          placeholder="Email or @username"
          value={inlineEmail}
          onChange={(e) => setInlineEmail(e.target.value)}
          required
        />
        <div className="ws-inline-auth-row">
          <input
            type="password"
            className="ws-input"
            placeholder="Password (8+ chars)"
            value={inlinePassword}
            minLength={8}
            onChange={(e) => setInlinePassword(e.target.value)}
            required
          />
          <button type="submit" className="ws-btn-blue" disabled={inlineAuthBusy}>
            {inlineAuthBusy ? "Signing in..." : "Sign in"}
          </button>
        </div>
      </div>
      {inlineAuthError && <p className="ws-inline-auth-err">{inlineAuthError}</p>}
      <p className="ws-inline-auth-hint">
        New to ORBIT?{" "}
        <a href="/register" className="ws-inline-auth-link">
          Create a free account
        </a>
      </p>
    </form>
  );

  return (
    <div
      className="ws-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {modal === "privacy" && (
        <div className="ws-modal-card" role="dialog" aria-modal="true" aria-label="Privacy & Data Telemetry">
          <div className="ws-modal-head">
            <div>
              <p className="eyebrow">PRIVACY ARCHITECTURE // LIVE STATUS</p>
              <h2 className="ws-modal-title">Data Lifecycle &amp; Residency</h2>
            </div>
            <button type="button" className="ws-modal-close" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          <div className="ws-modal-body">
            <div className="ws-privacy-block">
              <span className="ws-privacy-tag">1. STORED ON THIS DEVICE</span>
              <p>
                Document CRDT state, whiteboard shapes, layout presets, and session keys live locally
                in <code>IndexedDB</code> (<code>orbit-planet-{planet.slug}</code>).
              </p>
            </div>
            <div className="ws-privacy-block">
              <span className="ws-privacy-tag">2. PASSED IN TRANSIT</span>
              <p>
                Active transport: <strong>{connectionMode === "relay" ? "Local WebSocket Relay + BroadcastChannel" : "Local P2P BroadcastChannel"}</strong>.
                Voice streams travel via encrypted WebRTC DTLS-SRTP and are never recorded.
              </p>
            </div>
            <div className="ws-privacy-block">
              <span className="ws-privacy-tag">3. STORED PERSISTENTLY</span>
              <p>
                {planet.lifecycle === "persistent"
                  ? `Saved to Orbit registry under ${planet.ownerHandle || "your session"} (Visibility: ${planet.visibility.toUpperCase()}).`
                  : "None. This Planet is ephemeral and leaves no cloud history when everyone leaves."}
              </p>
            </div>

            <div className="ws-modal-actions-row">
              {confirmClear ? (
                <button
                  type="button"
                  className="ws-btn-danger"
                  onClick={() => {
                    clearAllLocalOrbitData();
                    onDataCleared();
                  }}
                >
                  Confirm Wipe All Local Data
                </button>
              ) : (
                <button
                  type="button"
                  className="ws-btn-secondary"
                  onClick={() => setConfirmClear(true)}
                >
                  Clear Local Data
                </button>
              )}
              <button type="button" className="ws-btn-primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === "share" && (
        <div className="ws-modal-card" role="dialog" aria-modal="true" aria-label="Share and Access Control">
          <div className="ws-modal-head">
            <div>
              <p className="eyebrow">INVITE &amp; ACCESS CONTROL</p>
              <h2 className="ws-modal-title">Share this Planet</h2>
            </div>
            <button type="button" className="ws-modal-close" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          <div className="ws-modal-body">
            <div className="ws-share-top">
              <div className="ws-qr-box" aria-label="Scannable QR code for Planet invite link">
                <svg
                  viewBox={`-4 -4 ${qrSize + 8} ${qrSize + 8}`}
                  width="128"
                  height="128"
                  shapeRendering="crispEdges"
                  role="img"
                  aria-label={`QR code for ${inviteUrl}`}
                >
                  <rect x={-4} y={-4} width={qrSize + 8} height={qrSize + 8} fill="#FFFFFF" />
                  {matrix.map((row, y) =>
                    row.map((cell, x) =>
                      cell ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#040406" /> : null
                    )
                  )}
                </svg>
              </div>
              <div className="ws-share-url-col">
                <span className="ws-field-lbl">INVITE LINK</span>
                <div className="ws-invite-row">
                  <code className="ws-invite-code">{inviteUrl}</code>
                  <button
                    type="button"
                    className="ws-btn-primary ws-btn-xs ws-btn-icon-row"
                    onClick={() => void handleCopyInvite()}
                  >
                    <RingCheck state={copyState} size={12} />
                    <TextMorph text={copyState === "done" ? "Copied" : "Copy"} />
                  </button>
                </div>
                <button type="button" className="ws-link-action" onClick={onRegenerateInvite}>
                  Revoke &amp; Regenerate Link
                </button>
              </div>
            </div>

            <div className="ws-field">
              <span className="ws-field-lbl">VISIBILITY</span>
              <div className="ws-seg-row">
                {(["unlisted", "private"] as PlanetVisibility[]).map((vis) => (
                  <button
                    key={vis}
                    type="button"
                    className={`ws-seg-btn ${planet.visibility === vis ? "is-active" : ""}`}
                    onClick={() => onUpdatePlanet({ ...planet, visibility: vis })}
                  >
                    {vis === "unlisted" ? "Unlisted · Link only" : "Private · Gate"}
                  </button>
                ))}
              </div>
            </div>

            <div className="ws-switch-row">
              <span>Require Knock Gate / Host Approval on Join</span>
              <OvershootSwitch
                checked={planet.knockGate}
                onChange={(next) => onUpdatePlanet({ ...planet, knockGate: next })}
              />
            </div>

            <div className="ws-field">
              <span className="ws-field-lbl">OPTIONAL ROOM PASSCODE</span>
              <input
                type="text"
                className="ws-input"
                placeholder="Leave blank for link-only access"
                value={planet.passcode}
                maxLength={24}
                onChange={(e) => onUpdatePlanet({ ...planet, passcode: e.target.value })}
              />
            </div>
          </div>
        </div>
      )}

      {modal === "save" && (
        <div className="ws-modal-card" role="dialog" aria-modal="true" aria-label="Save Persistent Planet">
          <div className="ws-modal-head">
            <div>
              <p className="eyebrow">KEEP YOUR WORKSPACE</p>
              <h2 className="ws-modal-title">Make Planet Persistent</h2>
            </div>
            <button type="button" className="ws-modal-close" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          <div className="ws-modal-body">
            {!signedInUser ? (
              renderInlineAuthCard(
                "Sign in to bind your local host session to your ORBIT account without losing live room edits:"
              )
            ) : (
              <>
                <p className="ws-muted-copy">
                  Signed in as <strong>{signedInUser}</strong>. Save this Planet to your Dashboard so
                  you can reopen, archive, or restore it later.
                </p>
                <div className="ws-switch-row">
                  <span>Also persist Chat History (Doc &amp; Board are always saved)</span>
                  <OvershootSwitch checked={persistChat} onChange={setPersistChat} />
                </div>
                <div className="ws-modal-actions-row">
                  <button type="button" className="ws-btn-secondary" onClick={onClose}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="ws-btn-primary"
                    onClick={() => onClaimAndSave(signedInUser, persistChat)}
                  >
                    Save Planet
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {modal === "publish" && (
        <div className="ws-modal-card" role="dialog" aria-modal="true" aria-label="Selective Publish to Explore">
          <div className="ws-modal-head">
            <div>
              <p className="eyebrow">SELECTIVE PUBLISHING // EXPLORE</p>
              <h2 className="ws-modal-title">Publish Planet Artefacts</h2>
            </div>
            <button type="button" className="ws-modal-close" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          <div className="ws-modal-body">
            {!signedInUser ? (
              renderInlineAuthCard(
                "Publishing to Explore requires an ORBIT account (your live workspace stays intact):"
              )
            ) : (
              <>
                <div className="ws-field">
                  <span className="ws-field-lbl">PUBLISH MODE</span>
                  <div className="ws-seg-row">
                    <button
                      type="button"
                      className={`ws-seg-btn ${pubMode === "snapshot" ? "is-active" : ""}`}
                      onClick={() => setPubMode("snapshot")}
                    >
                      Published Snapshot (Read-Only)
                    </button>
                    <button
                      type="button"
                      className={`ws-seg-btn ${pubMode === "live" ? "is-active" : ""}`}
                      onClick={() => setPubMode("live")}
                    >
                      Open Live Planet
                    </button>
                  </div>
                </div>

                <div className="ws-field">
                  <span className="ws-field-lbl">TITLE &amp; CATEGORY</span>
                  <input
                    type="text"
                    className="ws-input"
                    value={pubTitle}
                    maxLength={48}
                    onChange={(e) => setPubTitle(e.target.value)}
                  />
                  <CategoryCombobox value={pubCategory} onChange={setPubCategory} />
                </div>

                <div className="ws-field">
                  <span className="ws-field-lbl">EXPLORE SUMMARY</span>
                  <input
                    type="text"
                    className="ws-input"
                    value={pubSummary}
                    maxLength={120}
                    onChange={(e) => setPubSummary(e.target.value)}
                  />
                </div>

                <div className="ws-field">
                  <span className="ws-field-lbl">ARTEFACTS TO EXPOSE PUBLICLY</span>
                  <div className="ws-switch-row">
                    <span>Document Notes</span>
                    <OvershootSwitch checked={pubDoc} onChange={setPubDoc} />
                  </div>
                  <div className="ws-switch-row">
                    <span>Whiteboard Canvas</span>
                    <OvershootSwitch checked={pubBoard} onChange={setPubBoard} />
                  </div>
                  <div className="ws-switch-row">
                    <span>Private Chat History (excluded by default)</span>
                    <OvershootSwitch checked={pubChat} onChange={setPubChat} />
                  </div>
                </div>

                <p className="ws-privacy-summary">
                  Privacy review: {[pubDoc && "Document", pubBoard && "Whiteboard"].filter(Boolean).join(" + ") || "No workspace tools"} public
                  {" · "}
                  {pubChat ? "Chat INCLUDED publicly" : "Private Chat stays excluded"}.
                </p>

                <div className="ws-modal-actions-row">
                  {planet.visibility === "public" && planet.published && (
                    <button type="button" className="ws-btn-secondary" onClick={onUnpublishPlanet}>
                      Unpublish
                    </button>
                  )}
                  <button
                    type="button"
                    className="ws-btn-blue"
                    onClick={() =>
                      onPublishPlanet({
                        title: pubTitle.trim() || planet.title,
                        summary: pubSummary.trim() || planet.description,
                        category: pubCategory,
                        mode: pubMode,
                        includeDoc: pubDoc,
                        includeBoard: pubBoard,
                        includeChat: pubChat,
                      })
                    }
                  >
                    {planet.visibility === "public" ? "Update Listing" : "Publish to Explore"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
