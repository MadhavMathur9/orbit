import { recordBreadcrumb, recordClientDiagnostic } from "../observability.ts";
import type { OrbitSyncClient, PeerPresence, RtcSignalMessage } from "./sync-client.ts";

export interface VoiceState {
  joined: boolean;
  muted: boolean;
  forceMuted: boolean;
  deafened: boolean;
  listenOnly: boolean;
  speaking: boolean;
  autoplayBlocked: boolean;
  devices: MediaDeviceInfo[];
  selectedDeviceId: string;
  statusNote: string;
}

type VoiceListener = (state: VoiceState) => void;

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

/**
 * Tunes Opus SDP parameters for crisp, low-latency mono speech with DTX (silences idle
 * background noise to eliminate echo feedback loops) and in-band FEC for 5G packet loss.
 */
function tuneOpusSdp(sdp: string | undefined): string | undefined {
  if (!sdp) return sdp;
  const lines = sdp.split("\r\n");
  let opusPt = "";
  for (const line of lines) {
    const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
    if (m) {
      opusPt = m[1];
      break;
    }
  }
  if (!opusPt) return sdp;

  const targetParams: Record<string, string> = {
    minptime: "10",
    useinbandfec: "1",
    usedtx: "1",
    stereo: "0",
    "sprop-stereo": "0",
    maxaveragebitrate: "32000",
  };

  let updatedFmtp = false;
  for (let i = 0; i < lines.length; i++) {
    const prefix = `a=fmtp:${opusPt} `;
    if (lines[i].startsWith(prefix)) {
      const existing = lines[i].slice(prefix.length).trim();
      const kv = new Map<string, string>();
      for (const pair of existing.split(";")) {
        const clean = pair.trim();
        if (!clean) continue;
        const eq = clean.indexOf("=");
        if (eq > 0) kv.set(clean.slice(0, eq).trim(), clean.slice(eq + 1).trim());
      }
      for (const [k, v] of Object.entries(targetParams)) {
        kv.set(k, v);
      }
      const serialized = Array.from(kv.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join(";");
      lines[i] = `${prefix}${serialized}`;
      updatedFmtp = true;
      break;
    }
  }

  if (!updatedFmtp) {
    const rtpmapIdx = lines.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
    if (rtpmapIdx !== -1) {
      const serialized = Object.entries(targetParams)
        .map(([k, v]) => `${k}=${v}`)
        .join(";");
      lines.splice(rtpmapIdx + 1, 0, `a=fmtp:${opusPt} ${serialized}`);
    }
  }

  return lines.join("\r\n");
}

export class OrbitVoiceEngine {
  private readonly sync: OrbitSyncClient;
  private state: VoiceState = {
    joined: false,
    muted: false,
    forceMuted: false,
    deafened: false,
    listenOnly: false,
    speaking: false,
    autoplayBlocked: false,
    devices: [],
    selectedDeviceId: "",
    statusNote: "",
  };

  private localStream: MediaStream | null = null;
  private pcs = new Map<string, RTCPeerConnection>();
  private audioEls = new Map<string, HTMLAudioElement>();
  private remoteStreams = new Map<string, MediaStream>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private deferredSignals: RtcSignalMessage[] = [];
  private makingOffer = new Set<string>();
  private iceRestarted = new Set<string>();
  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  private iceFetchedAt = 0;
  private joining = false;
  private watchdogTimer = 0;
  private vadTimer = 0;
  private unlockHandlerAttached = false;

  private listeners = new Set<VoiceListener>();
  private speakingListeners = new Set<(speaking: boolean) => void>();
  private unsubPeers: () => void;
  private unsubRtc: () => void;

  constructor(sync: OrbitSyncClient) {
    this.sync = sync;
    this.unsubPeers = sync.subscribePeers((peers) => this.handlePeersChanged(peers));
    this.unsubRtc = sync.onRtcSignal((msg) => void this.handleRtcSignal(msg));
  }

  get currentState(): VoiceState {
    return this.state;
  }

  subscribe(cb: VoiceListener): () => void {
    this.listeners.add(cb);
    cb(this.state);
    return () => this.listeners.delete(cb);
  }

  onSpeakingChange(cb: (speaking: boolean) => void): () => void {
    this.speakingListeners.add(cb);
    return () => this.speakingListeners.delete(cb);
  }

  private patchState(patch: Partial<VoiceState>): void {
    this.state = { ...this.state, ...patch };
    for (const cb of this.listeners) cb(this.state);
  }

  private attachGestureAutoUnlock = (): void => {
    if (this.unlockHandlerAttached || typeof document === "undefined") return;
    this.unlockHandlerAttached = true;
    const onGesture = () => {
      this.unlockHandlerAttached = false;
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("touchstart", onGesture, true);
      document.removeEventListener("click", onGesture, true);
      void this.unlockRemoteAudio();
    };
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("touchstart", onGesture, true);
    document.addEventListener("click", onGesture, true);
  };

  async refreshDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = list.filter((d) => d.kind === "audioinput");
      this.patchState({ devices: audioInputs });
    } catch {
      // ignore enumeration errors
    }
  }

  private async refreshIceServers(): Promise<void> {
    if (Date.now() - this.iceFetchedAt < 30 * 60 * 1000 && this.iceFetchedAt > 0) return;
    try {
      const res = await fetch("/api/voice/ice-servers");
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        iceServers?: RTCIceServer[];
        turnEnabled?: boolean;
      };
      if (data.ok && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        this.iceServers = data.iceServers;
        this.iceFetchedAt = Date.now();
        recordBreadcrumb(
          "voice-ice",
          `Loaded ${data.iceServers.length} ICE servers (TURN=${Boolean(data.turnEnabled)})`
        );
      }
    } catch {
      // Keep default STUN servers
    }
  }

  async joinVoice(deviceId?: string): Promise<void> {
    this.joining = true;
    recordBreadcrumb("voice", "Joining voice call");

    const icePromise = this.refreshIceServers();
    let stream: MediaStream | null = null;
    let listenOnly = false;
    let statusNote = "Voice live";

    if (navigator.mediaDevices?.getUserMedia) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            echoCancellation: { ideal: true },
            noiseSuppression: { ideal: true },
            autoGainControl: { ideal: true },
            channelCount: { ideal: 1 },
            sampleRate: { ideal: 48000 },
          },
        });
      } catch {
        listenOnly = true;
        statusNote = "Listen-only (mic permission denied or absent)";
      }
    } else {
      listenOnly = true;
      statusNote = "Listen-only (no mic hardware API)";
    }

    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop();
    }
    this.localStream = stream;

    const initialMuted = listenOnly || this.state.forceMuted;
    if (stream) {
      for (const track of stream.getAudioTracks()) {
        if ("contentHint" in track) {
          track.contentHint = "speech";
        }
        if (initialMuted) {
          track.enabled = false;
        }
      }
    }

    await icePromise;
    this.joining = false;

    this.patchState({
      joined: true,
      listenOnly,
      muted: initialMuted,
      selectedDeviceId: deviceId || "",
      statusNote: this.state.forceMuted ? "Muted by Captain" : statusNote,
    });
    this.sync.updatePresence({ inVoice: true, speaking: false, muted: initialMuted });

    if (stream) {
      this.startStatsVad();
      void this.refreshDevices();
      for (const [remoteId, pc] of this.pcs.entries()) {
        const added = this.attachLocalTracks(pc);
        if (added) {
          void this.renegotiatePeer(remoteId, pc);
        }
      }
    }

    // Flush any WebRTC offers/ICE that arrived while user was approving mic permission
    if (this.deferredSignals.length > 0) {
      const queued = this.deferredSignals.splice(0, this.deferredSignals.length);
      for (const sig of queued) {
        void this.handleRtcSignal(sig);
      }
    }

    // Negotiate with all existing voice peers
    for (const peer of this.sync.peers) {
      if (peer.peerId !== this.sync.localPeerId && peer.inVoice) {
        await this.connectPeer(peer.peerId);
      }
    }

    // Watchdog: recover any peer stuck in new/disconnected/failed state
    window.clearInterval(this.watchdogTimer);
    this.watchdogTimer = window.setInterval(() => {
      if (!this.state.joined) return;
      for (const peer of this.sync.peers) {
        if (peer.peerId === this.sync.localPeerId || !peer.inVoice) continue;
        const pc = this.pcs.get(peer.peerId);
        if (!pc) {
          if (this.sync.localPeerId < peer.peerId) {
            void this.connectPeer(peer.peerId);
          }
          continue;
        }
        if (
          (pc.iceConnectionState === "failed" || pc.iceConnectionState === "disconnected") &&
          this.sync.localPeerId < peer.peerId
        ) {
          void this.renegotiatePeer(peer.peerId, pc, true);
        }
      }
    }, 5000);
  }

  leaveVoice(): void {
    this.joining = false;
    this.deferredSignals = [];
    window.clearInterval(this.watchdogTimer);
    window.clearInterval(this.vadTimer);
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop();
      this.localStream = null;
    }
    for (const peerId of Array.from(this.pcs.keys())) {
      this.cleanupPeer(peerId);
    }
    this.pcs.clear();
    this.pendingIce.clear();
    this.makingOffer.clear();
    this.iceRestarted.clear();

    this.sync.updatePresence({ inVoice: false, speaking: false, muted: false });
    this.patchState({
      joined: false,
      speaking: false,
      listenOnly: false,
      autoplayBlocked: false,
      statusNote: "",
    });
    for (const cb of this.speakingListeners) cb(false);
  }

  private cleanupPeer(peerId: string): void {
    const pc = this.pcs.get(peerId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.oniceconnectionstatechange = null;
      pc.close();
      this.pcs.delete(peerId);
    }
    const el = this.audioEls.get(peerId);
    if (el) {
      el.pause();
      el.srcObject = null;
      el.remove();
      this.audioEls.delete(peerId);
    }
    this.remoteStreams.delete(peerId);
    this.pendingIce.delete(peerId);
    this.makingOffer.delete(peerId);
    this.iceRestarted.delete(peerId);
  }

  setForceMuted(forced: boolean): void {
    if (forced === this.state.forceMuted) return;
    if (forced) {
      if (this.localStream) {
        for (const track of this.localStream.getAudioTracks()) {
          track.enabled = false;
        }
      }
      this.patchState({
        forceMuted: true,
        muted: true,
        speaking: false,
        statusNote: "Muted by Captain",
      });
      this.sync.updatePresence({ speaking: false, muted: true });
      for (const cb of this.speakingListeners) cb(false);
      return;
    }

    this.patchState({
      forceMuted: false,
      statusNote: this.state.joined ? "Voice live" : "",
    });
  }

  toggleMute(): void {
    if (!this.state.joined || this.state.listenOnly || this.state.forceMuted) return;
    const nextMuted = !this.state.muted;
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }
    this.patchState({ muted: nextMuted, speaking: nextMuted ? false : this.state.speaking });
    this.sync.updatePresence({
      muted: nextMuted,
      ...(nextMuted ? { speaking: false } : {}),
    });
    if (nextMuted) {
      for (const cb of this.speakingListeners) cb(false);
    }
  }

  toggleDeafen(): void {
    const nextDeafened = !this.state.deafened;
    for (const el of this.audioEls.values()) {
      el.muted = nextDeafened;
    }
    this.patchState({ deafened: nextDeafened });
  }

  async unlockRemoteAudio(): Promise<void> {
    let anyBlocked = false;
    for (const el of this.audioEls.values()) {
      el.muted = this.state.deafened;
      try {
        await el.play();
      } catch {
        anyBlocked = true;
      }
    }
    this.patchState({ autoplayBlocked: anyBlocked });
    if (anyBlocked) this.attachGestureAutoUnlock();
  }

  /**
   * Zero-AudioContext Voice Activity Detection via WebRTC getStats() `media-source.audioLevel`.
   * Keeps Android & iOS locked in hardware voice AEC mode (MODE_IN_COMMUNICATION) without
   * opening an AudioContext that would bypass or degrade echo cancellation.
   */
  private startStatsVad(): void {
    window.clearInterval(this.vadTimer);
    this.vadTimer = window.setInterval(() => {
      if (!this.state.joined || this.state.muted || this.state.listenOnly) return;
      const firstPc = this.pcs.values().next().value as RTCPeerConnection | undefined;
      if (!firstPc) return;
      void firstPc
        .getStats()
        .then((stats) => {
          let level = 0;
          stats.forEach((report) => {
            if (report.type === "media-source" && report.kind === "audio") {
              const v = (report as unknown as { audioLevel?: number }).audioLevel;
              if (typeof v === "number" && v > level) level = v;
            }
          });
          const speakingNow = level > 0.03;
          if (speakingNow !== this.state.speaking) {
            this.patchState({ speaking: speakingNow });
            this.sync.updatePresence({ speaking: speakingNow });
            for (const cb of this.speakingListeners) cb(speakingNow);
          }
        })
        .catch(() => {});
    }, 180);
  }

  private handlePeersChanged(peers: PeerPresence[]): void {
    if (!this.state.joined) return;
    const activeVoicePeers = peers.filter((p) => p.inVoice && p.peerId !== this.sync.localPeerId);
    const activeIds = new Set(activeVoicePeers.map((p) => p.peerId));

    for (const peerId of Array.from(this.pcs.keys())) {
      if (!activeIds.has(peerId)) {
        this.cleanupPeer(peerId);
      }
    }

    for (const peer of activeVoicePeers) {
      if (!this.pcs.has(peer.peerId) && this.sync.localPeerId < peer.peerId) {
        void this.connectPeer(peer.peerId);
      }
    }
  }

  /** Attaches local audio tracks to a PeerConnection without duplicating senders and caps bitrate. */
  private attachLocalTracks(pc: RTCPeerConnection): boolean {
    if (!this.localStream) return false;
    const existingTrackIds = new Set(
      pc
        .getSenders()
        .map((s) => s.track?.id)
        .filter((id): id is string => Boolean(id))
    );
    let added = false;
    for (const track of this.localStream.getAudioTracks()) {
      if (!existingTrackIds.has(track.id)) {
        const sender = pc.addTrack(track, this.localStream);
        added = true;
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = 32_000;
          void sender.setParameters(params).catch(() => {});
        } catch {
          // ignore unsupported setParameters
        }
      }
    }
    return added;
  }

  private ensurePeerConnection(remoteId: string): RTCPeerConnection {
    let pc = this.pcs.get(remoteId);
    if (pc) return pc;

    pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 4,
    });
    this.pcs.set(remoteId, pc);
    this.attachLocalTracks(pc);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sync.sendRtcSignal(remoteId, "rtc-ice", e.candidate.toJSON());
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc?.iceConnectionState;
      recordBreadcrumb("voice-ice", `${remoteId.slice(0, 6)}: ${state}`);
      if (state === "connected" || state === "completed") {
        this.iceRestarted.delete(remoteId);
      } else if (state === "failed" && !this.iceRestarted.has(remoteId)) {
        this.iceRestarted.add(remoteId);
        recordClientDiagnostic({
          code: "ORBIT_VOICE_ICE_FAILED",
          severity: "warn",
          subsystem: "webrtc-voice",
          sourceFile: "src/workspace/voice-engine.ts",
          summary: `ICE connection failed with peer ${remoteId.slice(0, 6)}; attempting ICE restart.`,
          rootCause: "Peer NAT traversal failed; retrying ICE negotiation over TURN.",
          remediation: ["Verify Coturn TURN UDP/TCP 3478 reachability if error repeats."],
        });
        window.setTimeout(() => {
          const livePc = this.pcs.get(remoteId);
          if (livePc && livePc.iceConnectionState === "failed") {
            void this.renegotiatePeer(remoteId, livePc, true);
          }
        }, 1200);
      }
    };

    pc.ontrack = (e) => {
      // Minimize receiver jitter/playout buffer delay (cuts 100-200ms lag over TURN/5G)
      const receiver = e.receiver as RTCRtpReceiver & {
        playoutDelayHint?: number;
        jitterBufferTarget?: number;
      };
      try {
        if ("playoutDelayHint" in receiver) receiver.playoutDelayHint = 0.02;
        if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 20;
      } catch {
        // ignore unsupported receiver hints
      }

      const stream = e.streams[0] || new MediaStream([e.track]);
      this.remoteStreams.set(remoteId, stream);
      recordBreadcrumb("voice-track", `Received remote ${e.track.kind} from ${remoteId.slice(0, 6)}`);

      // Always play strictly through a single native <audio> element so hardware AEC cancels echo
      let audio = this.audioEls.get(remoteId);
      if (!audio) {
        audio = document.createElement("audio");
        audio.autoplay = true;
        audio.setAttribute("playsinline", "");
        audio.setAttribute("webkit-playsinline", "");
        (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
        audio.muted = this.state.deafened;
        audio.srcObject = stream;
        audio.style.position = "fixed";
        audio.style.width = "1px";
        audio.style.height = "1px";
        audio.style.opacity = "0";
        audio.style.pointerEvents = "none";
        document.body.appendChild(audio);
        this.audioEls.set(remoteId, audio);
      } else {
        audio.srcObject = stream;
      }

      void audio.play().catch(() => {
        this.patchState({ autoplayBlocked: true });
        this.attachGestureAutoUnlock();
      });
    };

    return pc;
  }

  private async flushPendingIce(remoteId: string, pc: RTCPeerConnection): Promise<void> {
    const queued = this.pendingIce.get(remoteId);
    if (!queued || queued.length === 0) return;
    this.pendingIce.delete(remoteId);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore stale candidate
      }
    }
  }

  private async setLocalTunedDescription(
    pc: RTCPeerConnection,
    desc: RTCSessionDescriptionInit
  ): Promise<RTCSessionDescriptionInit> {
    const tuned: RTCSessionDescriptionInit = {
      type: desc.type,
      sdp: tuneOpusSdp(desc.sdp),
    };
    try {
      await pc.setLocalDescription(tuned);
      return pc.localDescription || tuned;
    } catch {
      await pc.setLocalDescription(desc);
      return pc.localDescription || desc;
    }
  }

  private async renegotiatePeer(
    remoteId: string,
    pc: RTCPeerConnection,
    iceRestart = false
  ): Promise<void> {
    if (this.makingOffer.has(remoteId)) return;
    this.makingOffer.add(remoteId);
    try {
      const offer = await pc.createOffer({ offerToReceiveAudio: true, iceRestart });
      if (pc.signalingState !== "stable") return;
      const localDesc = await this.setLocalTunedDescription(pc, offer);
      this.sync.sendRtcSignal(remoteId, "rtc-offer", localDesc);
    } catch {
      // ignore offer errors
    } finally {
      this.makingOffer.delete(remoteId);
    }
  }

  private async connectPeer(remoteId: string): Promise<void> {
    if (this.pcs.has(remoteId)) return;
    const pc = this.ensurePeerConnection(remoteId);
    await this.renegotiatePeer(remoteId, pc, false);
  }

  private async handleRtcSignal(msg: RtcSignalMessage): Promise<void> {
    if (!this.state.joined) {
      if (this.joining && this.deferredSignals.length < 40) {
        this.deferredSignals.push(msg);
      }
      return;
    }
    const pc = this.ensurePeerConnection(msg.from);
    try {
      if (msg.type === "rtc-offer") {
        const desc = msg.payload as RTCSessionDescriptionInit;
        const polite = this.sync.localPeerId < msg.from;
        const offerCollision = this.makingOffer.has(msg.from) || pc.signalingState !== "stable";

        if (offerCollision) {
          if (!polite) return;
          await pc.setLocalDescription({ type: "rollback" });
        }

        await pc.setRemoteDescription(new RTCSessionDescription(desc));
        this.attachLocalTracks(pc);
        await this.flushPendingIce(msg.from, pc);

        const answer = await pc.createAnswer();
        const localDesc = await this.setLocalTunedDescription(pc, answer);
        this.sync.sendRtcSignal(msg.from, "rtc-answer", localDesc);
      } else if (msg.type === "rtc-answer") {
        const desc = msg.payload as RTCSessionDescriptionInit;
        if (pc.signalingState === "have-local-offer") {
          await pc.setRemoteDescription(new RTCSessionDescription(desc));
          await this.flushPendingIce(msg.from, pc);
        }
      } else if (msg.type === "rtc-ice") {
        const cand = msg.payload as RTCIceCandidateInit;
        if (!cand) return;
        if (!pc.remoteDescription || !pc.remoteDescription.type) {
          const list = this.pendingIce.get(msg.from) || [];
          if (list.length < 64) {
            list.push(cand);
            this.pendingIce.set(msg.from, list);
          }
          return;
        }
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      }
    } catch (err) {
      recordBreadcrumb(
        "voice-signal-err",
        `${msg.type} from ${msg.from.slice(0, 6)}: ${err instanceof Error ? err.message : "err"}`
      );
    }
  }

  destroy(): void {
    this.leaveVoice();
    this.unsubPeers();
    this.unsubRtc();
    this.listeners.clear();
    this.speakingListeners.clear();
  }
}
