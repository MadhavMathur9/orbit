import { useMemo, useRef, useState } from "react";
import {
  BoardSpaceIcon,
  CloseIcon,
  CrownIcon,
  DocSpaceIcon,
  EyeIcon,
  KickUserIcon,
  MicOffIcon,
  SearchIcon,
  VoiceIcon,
} from "./doc-icons.tsx";
import type { PeerPresence } from "./sync-client.ts";

export interface CrewPermission {
  mutedByCaptain?: boolean;
  docRestricted?: boolean;
  boardRestricted?: boolean;
  viewOnly?: boolean;
}

interface CrewDrawerProps {
  open: boolean;
  geniePhase?: "in" | "out";
  genieDy?: number;
  drawerRef: React.RefObject<HTMLDivElement | null>;
  peers: PeerPresence[];
  localPeerId: string;
  captainPeerId: string | null;
  isCaptain: boolean;
  permissions: Record<string, CrewPermission>;
  onClose: () => void;
  onToggleMute: (peerId: string) => void;
  onToggleDocRestrict: (peerId: string) => void;
  onToggleBoardRestrict: (peerId: string) => void;
  onToggleViewOnly: (peerId: string) => void;
  onKickPeer: (peerId: string, callsign: string) => void;
  onOpenShare: () => void;
}

export function CrewDrawer({
  open,
  geniePhase = "in",
  genieDy = -260,
  drawerRef,
  peers,
  localPeerId,
  captainPeerId,
  isCaptain,
  permissions,
  onClose,
  onToggleMute,
  onToggleDocRestrict,
  onToggleBoardRestrict,
  onToggleViewOnly,
  onKickPeer,
  onOpenShare,
}: CrewDrawerProps) {
  const [query, setQuery] = useState("");
  const [confirmKickPeerId, setConfirmKickPeerId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const sortedAndFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...peers].sort((a, b) => {
      if (a.peerId === captainPeerId) return -1;
      if (b.peerId === captainPeerId) return 1;
      if (a.peerId === localPeerId) return -1;
      if (b.peerId === localPeerId) return 1;
      return a.callsign.localeCompare(b.callsign);
    });

    if (!q) return sorted;
    return sorted.filter((peer) => {
      const perm = permissions[peer.peerId] || {};
      const tokens = [
        peer.callsign.toLowerCase(),
        peer.peerId === captainPeerId ? "captain" : "",
        peer.peerId === localPeerId ? "you" : "",
        peer.inVoice ? "voice" : "",
        peer.muted || perm.mutedByCaptain ? "muted" : "",
        perm.viewOnly ? "view" : "",
        perm.docRestricted ? "doc" : "",
        perm.boardRestricted ? "board" : "",
      ].join(" ");
      return tokens.includes(q);
    });
  }, [peers, query, captainPeerId, localPeerId, permissions]);

  if (!open) return null;

  return (
    <aside
      ref={drawerRef}
      className={`ws-crew-drawer ws-genie-crew is-genie-${geniePhase}`}
      style={{ "--crew-genie-dy": `${genieDy}px` } as React.CSSProperties}
      role="dialog"
      aria-label="Planet Crew"
    >
      <div className="ws-crew-head">
        <div className="ws-crew-head-left">
          <h3 className="ws-crew-title">Crew</h3>
          <span className="ws-crew-count">{peers.length} in orbit</span>
          {isCaptain && (
            <span className="ws-crew-captain-badge" title="You are the Captain (admin) of this Planet">
              <CrownIcon size={11} />
              <span>CAPTAIN</span>
            </span>
          )}
        </div>
        <button
          type="button"
          className="ws-icon-btn"
          onClick={onClose}
          title="Close Crew panel"
          aria-label="Close Crew panel"
        >
          <CloseIcon size={13} />
        </button>
      </div>

      <div className="ws-crew-search-wrap">
        <div className="ws-crew-search-shell">
          <span className="ws-crew-search-icon" aria-hidden="true">
            <SearchIcon size={13} />
          </span>
          <input
            ref={searchInputRef}
            type="text"
            className="ws-crew-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search crew..."
            aria-label="Search crew participants"
          />
          {query && (
            <button
              type="button"
              className="ws-crew-search-clear"
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
              aria-label="Clear crew search"
            >
              <CloseIcon size={11} />
            </button>
          )}
        </div>
      </div>

      <div className="ws-crew-list">
        {sortedAndFiltered.length === 0 ? (
          <div className="ws-crew-empty-hint">
            No participants match &ldquo;{query.trim()}&rdquo;.
          </div>
        ) : (
          sortedAndFiltered.map((peer) => {
            const isPeerCaptain = peer.peerId === captainPeerId;
            const isLocal = peer.peerId === localPeerId;
            const perm = permissions[peer.peerId] || {};
            const micMuted = Boolean(perm.mutedByCaptain || peer.muted);
            const docLocked = Boolean(perm.docRestricted || perm.viewOnly);
            const boardLocked = Boolean(perm.boardRestricted || perm.viewOnly);
            const isConfirmingKick = confirmKickPeerId === peer.peerId;

            let voiceStatus = "Online";
            if (peer.inVoice) {
              if (micMuted) voiceStatus = "In Voice · Muted";
              else if (peer.speaking) voiceStatus = "In Voice · Speaking";
              else voiceStatus = "In Voice · Live";
            }

            return (
              <div key={peer.peerId} className="ws-crew-card">
                <div className="ws-crew-row-top">
                  <span
                    className={`ws-crew-avatar ${peer.speaking ? "is-speaking" : ""} ${
                      isPeerCaptain ? "is-captain" : ""
                    }`}
                  >
                    {peer.callsign.slice(0, 2).toUpperCase()}
                  </span>

                  <div className="ws-crew-meta">
                    <div className="ws-crew-name-row">
                      <span className="ws-crew-name">{peer.callsign}</span>
                      {isLocal && <span className="ws-crew-you">(You)</span>}
                      {isPeerCaptain && (
                        <span className="ws-crew-captain-badge">
                          <CrownIcon size={10} />
                          <span>CAPTAIN</span>
                        </span>
                      )}
                    </div>

                    <div className="ws-crew-status-row">
                      <span className="ws-crew-status-txt">{voiceStatus}</span>
                      {perm.mutedByCaptain && (
                        <span className="ws-crew-chip is-restricted">MIC MUTED</span>
                      )}
                      {perm.viewOnly ? (
                        <span className="ws-crew-chip is-view-only">VIEW ONLY</span>
                      ) : (
                        <>
                          {perm.docRestricted && (
                            <span className="ws-crew-chip is-restricted">DOC LOCKED</span>
                          )}
                          {perm.boardRestricted && (
                            <span className="ws-crew-chip is-restricted">BOARD LOCKED</span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {isCaptain && !isLocal && !isPeerCaptain && (
                  <div className="ws-crew-ctrl-row" role="group" aria-label={`Manage ${peer.callsign}`}>
                    <button
                      type="button"
                      className={`ws-crew-ctrl-btn ${perm.mutedByCaptain ? "is-restricted" : ""}`}
                      onClick={() => onToggleMute(peer.peerId)}
                      title={
                        perm.mutedByCaptain
                          ? "Unmute participant mic"
                          : "Mute participant mic"
                      }
                      aria-pressed={Boolean(perm.mutedByCaptain)}
                    >
                      {perm.mutedByCaptain ? <MicOffIcon size={12} /> : <VoiceIcon size={12} />}
                      <span>{perm.mutedByCaptain ? "Unmute" : "Mute"}</span>
                    </button>

                    <button
                      type="button"
                      className={`ws-crew-ctrl-btn ${docLocked ? "is-restricted" : ""}`}
                      onClick={() => onToggleDocRestrict(peer.peerId)}
                      title={
                        docLocked
                          ? "Allow Document editing"
                          : "Restrict Document editing"
                      }
                      aria-pressed={docLocked}
                    >
                      <DocSpaceIcon size={12} />
                      <span>Doc</span>
                    </button>

                    <button
                      type="button"
                      className={`ws-crew-ctrl-btn ${boardLocked ? "is-restricted" : ""}`}
                      onClick={() => onToggleBoardRestrict(peer.peerId)}
                      title={
                        boardLocked
                          ? "Allow Drawing Board editing"
                          : "Restrict Drawing Board editing"
                      }
                      aria-pressed={boardLocked}
                    >
                      <BoardSpaceIcon size={12} />
                      <span>Board</span>
                    </button>

                    <button
                      type="button"
                      className={`ws-crew-ctrl-btn ${perm.viewOnly ? "is-view-only" : ""}`}
                      onClick={() => onToggleViewOnly(peer.peerId)}
                      title={
                        perm.viewOnly
                          ? "Disable View-Only mode"
                          : "Put in View-Only mode (locks Doc & Board)"
                      }
                      aria-pressed={Boolean(perm.viewOnly)}
                    >
                      <EyeIcon size={12} />
                      <span>View</span>
                    </button>

                    <button
                      type="button"
                      className={`ws-crew-ctrl-btn ${isConfirmingKick ? "is-danger" : ""}`}
                      onClick={() => {
                        if (!isConfirmingKick) {
                          setConfirmKickPeerId(peer.peerId);
                          return;
                        }
                        setConfirmKickPeerId(null);
                        onKickPeer(peer.peerId, peer.callsign);
                      }}
                      title={
                        isConfirmingKick
                          ? "Click again to kick participant out"
                          : "Kick participant out of Planet"
                      }
                    >
                      <KickUserIcon size={12} />
                      <span>{isConfirmingKick ? "Sure?" : "Kick"}</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}

        {peers.length <= 1 && !query.trim() && (
          <div className="ws-crew-empty-hint">
            <p>
              {isCaptain
                ? "You're the Captain of this Planet. Invite crew via Share to manage mic, Doc, Board, and View Mode controls."
                : "No other crew members in orbit yet. Share this Planet link to collaborate."}
            </p>
            <button type="button" className="ws-btn-secondary ws-btn-xs" onClick={onOpenShare}>
              Invite Crew
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
