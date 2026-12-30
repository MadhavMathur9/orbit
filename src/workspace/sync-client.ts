import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { recordBreadcrumb, recordClientDiagnostic, recordPerfMetric } from "../observability.ts";
import { getLocalIdentity } from "../planet-store.ts";

export type ConnectionMode = "relay" | "p2p-local" | "offline";

export interface PeerPresence {
  peerId: string;
  callsign: string;
  activePanel: string;
  speaking: boolean;
  inVoice: boolean;
  muted?: boolean;
  lastSeen: number;
}

export interface RtcSignalMessage {
  type: "rtc-offer" | "rtc-answer" | "rtc-ice";
  from: string;
  payload: unknown;
}

type PeerListener = (peers: PeerPresence[]) => void;
type ConnListener = (mode: ConnectionMode) => void;
type ControlListener = (type: string, payload: unknown) => void;
type RtcListener = (msg: RtcSignalMessage) => void;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function resolveRelayUrl(slug: string, peerId: string): string {
  const custom = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_ORBIT_RELAY_URL;
  const qs = `room=${encodeURIComponent(slug)}&peer=${encodeURIComponent(peerId)}`;
  if (custom) {
    const sep = custom.includes("?") ? "&" : "?";
    return `${custom}${sep}${qs}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const port = window.location.port;
  // On Vite dev/preview port 4173, connect to local relay :4174; everywhere else use same-origin /ws
  if (port === "4173") {
    const host = window.location.hostname || "127.0.0.1";
    return `${proto}//${host}:4174?${qs}`;
  }
  return `${proto}//${window.location.host}/ws?${qs}`;
}

export class OrbitSyncClient {
  readonly slug: string;
  readonly localPeerId: string;
  readonly ydoc: Y.Doc;
  readonly persistence: IndexeddbPersistence;

  private ws: WebSocket | null = null;
  private bc: BroadcastChannel | null = null;
  private destroyed = false;
  private reconnectTimer = 0;
  private heartbeatTimer = 0;
  private retryMs = 1500;
  private mode: ConnectionMode = "p2p-local";

  private peerMap = new Map<string, PeerPresence>();
  private selfPresence: PeerPresence;

  private peerListeners = new Set<PeerListener>();
  private connListeners = new Set<ConnListener>();
  private controlListeners = new Set<ControlListener>();
  private rtcListeners = new Set<RtcListener>();

  constructor(slug: string, peerId: string, callsign: string) {
    this.slug = slug;
    this.localPeerId = peerId;
    this.ydoc = new Y.Doc();
    this.persistence = new IndexeddbPersistence(`orbit-planet-${slug}`, this.ydoc);

    this.selfPresence = {
      peerId,
      callsign,
      activePanel: "doc",
      speaking: false,
      inVoice: false,
      muted: false,
      lastSeen: Date.now(),
    };
    this.peerMap.set(peerId, this.selfPresence);

    this.ydoc.on("update", this.handleDocUpdate);
    this.initBroadcastChannel();
    this.connectWebSocket();

    this.heartbeatTimer = window.setInterval(() => {
      this.pruneStalePeers();
      this.broadcastPresence();
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      }
    }, 4000);
  }

  get connectionMode(): ConnectionMode {
    return this.mode;
  }

  get peers(): PeerPresence[] {
    return Array.from(this.peerMap.values()).sort((a, b) =>
      a.peerId === this.localPeerId ? -1 : b.peerId === this.localPeerId ? 1 : a.callsign.localeCompare(b.callsign)
    );
  }

  subscribePeers(cb: PeerListener): () => void {
    this.peerListeners.add(cb);
    cb(this.peers);
    return () => this.peerListeners.delete(cb);
  }

  subscribeConnection(cb: ConnListener): () => void {
    this.connListeners.add(cb);
    cb(this.mode);
    return () => this.connListeners.delete(cb);
  }

  subscribeControl(cb: ControlListener): () => void {
    this.controlListeners.add(cb);
    return () => this.controlListeners.delete(cb);
  }

  onRtcSignal(cb: RtcListener): () => void {
    this.rtcListeners.add(cb);
    return () => this.rtcListeners.delete(cb);
  }

  updatePresence(patch: Partial<Omit<PeerPresence, "peerId" | "lastSeen">>): void {
    this.selfPresence = {
      ...this.selfPresence,
      ...patch,
      lastSeen: Date.now(),
    };
    this.peerMap.set(this.localPeerId, this.selfPresence);
    this.emitPeers();
    this.broadcastPresence();
  }

  sendRtcSignal(to: string, type: "rtc-offer" | "rtc-answer" | "rtc-ice", payload: unknown): void {
    const packet = { type, to, from: this.localPeerId, payload };
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(packet));
    }
    this.bc?.postMessage(packet);
  }

  broadcastRoomControl(
    type: "room-revoke" | "room-lock" | "crew-kick" | "crew-mute",
    payload: unknown
  ): void {
    const packet = { type, from: this.localPeerId, payload };
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(packet));
    }
    this.bc?.postMessage(packet);
  }

  evictPeer(peerId: string): void {
    if (peerId === this.localPeerId) return;
    if (this.peerMap.delete(peerId)) {
      this.emitPeers();
    }
  }

  private setMode(next: ConnectionMode): void {
    if (this.mode === next) return;
    this.mode = next;
    for (const cb of this.connListeners) cb(next);
  }

  private emitPeers(): void {
    const list = this.peers;
    for (const cb of this.peerListeners) cb(list);
  }

  private pruneStalePeers(): void {
    const cutoff = Date.now() - 14_000;
    let changed = false;
    for (const [id, p] of this.peerMap.entries()) {
      if (id !== this.localPeerId && p.lastSeen < cutoff) {
        this.peerMap.delete(id);
        changed = true;
      }
    }
    if (changed) this.emitPeers();
  }

  private handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === "remote" || this.destroyed) return;
    const encoded = bytesToBase64(update);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "yjs-update", update: encoded }));
    }
    this.bc?.postMessage({ type: "yjs-update", from: this.localPeerId, update: encoded });
  };

  private broadcastPresence(): void {
    if (this.destroyed) return;
    this.selfPresence.lastSeen = Date.now();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "awareness", meta: this.selfPresence }));
    }
    this.bc?.postMessage({ type: "awareness", peerId: this.localPeerId, meta: this.selfPresence });
  }

  private handleIncomingPacket(msg: Record<string, unknown>): void {
    const type = typeof msg.type === "string" ? msg.type : "";
    if (!type) return;

    if (type === "pong" && typeof msg.ts === "number") {
      recordPerfMetric("wsRttMs", Math.max(0, Date.now() - msg.ts));
      return;
    }

    if (type === "error" && typeof msg.code === "string") {
      recordClientDiagnostic({
        code: msg.code,
        severity: "warn",
        subsystem: "ws-relay",
        sourceFile: "src/workspace/sync-client.ts",
        summary: typeof msg.summary === "string" ? msg.summary : "WebSocket relay rejected action.",
        rootCause: "Server WebSocket relay returned an error frame.",
        remediation: ["Check Captain permissions or message rate limits."],
      });
      return;
    }

    if (type === "yjs-update" && typeof msg.update === "string") {
      if (msg.from === this.localPeerId) return;
      Y.applyUpdate(this.ydoc, base64ToBytes(msg.update), "remote");
      return;
    }

    if (type === "yjs-sync-res" && Array.isArray(msg.updates)) {
      this.ydoc.transact(() => {
        for (const u of msg.updates as unknown[]) {
          if (typeof u === "string") {
            Y.applyUpdate(this.ydoc, base64ToBytes(u), "remote");
          }
        }
      }, "remote");
      if (Array.isArray(msg.peers)) {
        for (const item of msg.peers as Array<{ peerId?: string; meta?: Partial<PeerPresence> }>) {
          if (item.peerId && item.peerId !== this.localPeerId) {
            this.peerMap.set(item.peerId, {
              peerId: item.peerId,
              callsign: item.meta?.callsign || `Orbit-${item.peerId.slice(0, 4)}`,
              activePanel: item.meta?.activePanel || "doc",
              speaking: Boolean(item.meta?.speaking),
              inVoice: Boolean(item.meta?.inVoice),
              muted: Boolean(item.meta?.muted),
              lastSeen: Date.now(),
            });
          }
        }
        this.emitPeers();
      }
      return;
    }

    if (type === "awareness" && typeof msg.peerId === "string" && msg.peerId !== this.localPeerId) {
      const meta = (msg.meta || {}) as Partial<PeerPresence>;
      this.peerMap.set(msg.peerId, {
        peerId: msg.peerId,
        callsign: meta.callsign || `Orbit-${msg.peerId.slice(0, 4)}`,
        activePanel: meta.activePanel || "doc",
        speaking: Boolean(meta.speaking),
        inVoice: Boolean(meta.inVoice),
        muted: Boolean(meta.muted),
        lastSeen: Date.now(),
      });
      this.emitPeers();
      return;
    }

    if (type === "peer-joined" && typeof msg.peerId === "string" && msg.peerId !== this.localPeerId) {
      if (!this.peerMap.has(msg.peerId)) {
        this.peerMap.set(msg.peerId, {
          peerId: msg.peerId,
          callsign: `Peer-${msg.peerId.slice(0, 4)}`,
          activePanel: "doc",
          speaking: false,
          inVoice: false,
          muted: false,
          lastSeen: Date.now(),
        });
        this.emitPeers();
      }
      // Send full Yjs state over BC/WS + fresh awareness so local-only peers stay synced
      this.broadcastPresence();
      const stateUpdate = bytesToBase64(Y.encodeStateAsUpdate(this.ydoc));
      this.bc?.postMessage({ type: "yjs-update", from: this.localPeerId, update: stateUpdate });
      return;
    }

    if (type === "peer-left" && typeof msg.peerId === "string") {
      if (this.peerMap.delete(msg.peerId)) {
        this.emitPeers();
      }
      return;
    }

    if (type === "rtc-offer" || type === "rtc-answer" || type === "rtc-ice") {
      if (msg.to && msg.to !== this.localPeerId) return;
      if (typeof msg.from === "string" && msg.from !== this.localPeerId) {
        const signal: RtcSignalMessage = {
          type,
          from: msg.from,
          payload: msg.payload,
        };
        for (const cb of this.rtcListeners) cb(signal);
      }
      return;
    }

    if (type === "room-revoke" || type === "room-lock" || type === "crew-kick" || type === "crew-mute") {
      if (msg.from === this.localPeerId) return;
      for (const cb of this.controlListeners) cb(type, msg.payload);
    }
  }

  private initBroadcastChannel(): void {
    if (typeof BroadcastChannel === "undefined") return;
    try {
      this.bc = new BroadcastChannel(`orbit-planet-${this.slug}`);
      this.bc.onmessage = (e) => {
        if (e.data && typeof e.data === "object") {
          this.handleIncomingPacket(e.data as Record<string, unknown>);
        }
      };
      this.bc.postMessage({ type: "peer-joined", peerId: this.localPeerId });
      const stateUpdate = bytesToBase64(Y.encodeStateAsUpdate(this.ydoc));
      this.bc.postMessage({ type: "yjs-update", from: this.localPeerId, update: stateUpdate });
    } catch {
      this.bc = null;
    }
  }

  private connectWebSocket(): void {
    if (this.destroyed || typeof WebSocket === "undefined") return;
    const t0 = performance.now();
    try {
      const ws = new WebSocket(resolveRelayUrl(this.slug, this.localPeerId));
      this.ws = ws;

      ws.addEventListener("open", () => {
        recordPerfMetric("wsConnectMs", performance.now() - t0);
        recordBreadcrumb("ws", `Connected to room ${this.slug}`);
        this.retryMs = 1500;
        this.setMode("relay");
        // Authenticate Captain authority over WS message body (never in URL query string)
        const hostToken = getLocalIdentity().hostSecret;
        if (hostToken) {
          ws.send(JSON.stringify({ type: "auth", hostToken }));
        }
        const fullUpdate = bytesToBase64(Y.encodeStateAsUpdate(this.ydoc));
        ws.send(JSON.stringify({ type: "yjs-update", update: fullUpdate }));
        this.broadcastPresence();
      });

      ws.addEventListener("message", (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
          this.handleIncomingPacket(parsed);
        } catch {
          // ignore malformed messages
        }
      });

      ws.addEventListener("close", () => {
        this.ws = null;
        if (this.destroyed) return;
        this.setMode(navigator.onLine ? "p2p-local" : "offline");
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = window.setTimeout(() => this.connectWebSocket(), this.retryMs);
        this.retryMs = Math.min(15_000, Math.round(this.retryMs * 1.6));
      });

      ws.addEventListener("error", () => {
        // Close listener handles fallback cleanly without polluting UX
      });
    } catch {
      this.setMode("p2p-local");
    }
  }

  destroy(): void {
    this.destroyed = true;
    window.clearTimeout(this.reconnectTimer);
    window.clearInterval(this.heartbeatTimer);
    this.ydoc.off("update", this.handleDocUpdate);
    this.bc?.postMessage({ type: "peer-left", peerId: this.localPeerId });
    this.bc?.close();
    this.ws?.close();
    void this.persistence.destroy();
    this.ydoc.destroy();
    this.peerListeners.clear();
    this.connListeners.clear();
    this.controlListeners.clear();
    this.rtcListeners.clear();
  }
}
