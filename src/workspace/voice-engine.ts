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

interface WebAudioFallbackNode {
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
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
  private fallbackNodes = new Map<string, WebAudioFallbackNode>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private deferredSignals: RtcSignalMessage[] = [];
  private makingOffer = new Set<string>();
  private iceRestarted = new Set<string>();
  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  private iceFetchedAt = 0;
  private joining = false;
  private watchdogTimer = 0;
  private audioCtx: AudioContext | null = null;
  private playbackCtx: AudioContext | null = null;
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

  /** Synchronously unlock an AudioContext inside the user's tap/click gesture (critical for mobile). */
  private unlockPlaybackContext(): void {
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!this.playbackCtx || this.playbackCtx.state === "closed") {
        this.playbackCtx = new Ctx();
      }
      if (this.playbackCtx.state === "suspended") {
        void this.playbackCtx.resume().catch(() => {});
      }
    } catch {
      // ignore unsupported AudioContext
    }
  }

  private attachGestureAutoUnlock = (): void => {
    if (this.unlockHandlerAttached || typeof document === "undefined") return;
    this.unlockHandlerAttached = true;
    const onGesture = () => {
      this.unlockHandlerAttached = false;
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("touchstart", onGesture, true);
      document.removeEventListener("click", onGesture, true);
      this.unlockPlaybackContext();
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
      const data = (await res.json()) as { ok?: boolean; iceServers?: RTCIceServer[]; turnEnabled?: boolean };
      if (data.ok && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        this.iceServers = data.iceServers;
        this.iceFetchedAt = Date.now();
        recordBreadcrumb("voice-ice", `Loaded ${data.iceServers.length} ICE servers (TURN=${Boolean(data.turnEnabled)})`);
      }
    } catch {
      // Keep default STUN servers
    }
  }

  async joinVoice(deviceId?: string): Promise<void> {
    // Unlock playback AudioContext synchronously inside user click/tap gesture before any await
    this.unlockPlaybackContext();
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
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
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
    if (stream && initialMuted) {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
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
      this.startVad(stream);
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
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    for (const peerId of Array.from(this.pcs.keys())) {
      this.cleanupPeer(peerId);
    }
    this.pcs.clear();
    this.pendingIce.clear();
    this.makingOffer.clear();
    this.iceRestarted.clear();
    if (this.playbackCtx) {
      void this.playbackCtx.close().catch(() => {});
      this.playbackCtx = null;
    }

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
    const fb = this.fallbackNodes.get(peerId);
    if (fb) {
      try {
        fb.source.disconnect();
        fb.gain.disconnect();
      } catch {
        // ignore
      }
      this.fallbackNodes.delete(peerId);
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
    for (const fb of this.fallbackNodes.values()) {
      fb.gain.gain.value = nextDeafened ? 0 : 1;
    }
    this.patchState({ deafened: nextDeafened });
  }

  async unlockRemoteAudio(): Promise<void> {
    this.unlockPlaybackContext();
    let anyBlocked = false;
    for (const [peerId, el] of this.audioEls.entries()) {
      el.muted = this.state.deafened;
      try {
        await el.play();
        // If native <audio> unlocked cleanly, mute any Web Audio fallback to prevent double audio
        const fb = this.fallbackNodes.get(peerId);
        if (fb) fb.gain.gain.value = 0;
      } catch {
        anyBlocked = true;
      }
    }
    this.patchState({ autoplayBlocked: anyBlocked });
    if (anyBlocked) this.attachGestureAutoUnlock();
  }

  private startVad(stream: MediaStream): void {
    window.clearInterval(this.vadTimer);
    if (this.audioCtx) void this.audioCtx.close().catch(() => {});

    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      this.audioCtx = ctx;
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      this.vadTimer = window.setInterval(() => {
        if (!this.state.joined || this.state.muted || this.state.listenOnly) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        const speakingNow = avg > 16;
        if (speakingNow !== this.state.speaking) {
          this.patchState({ speaking: speakingNow });
          this.sync.updatePresence({ speaking: speakingNow });
          for (const cb of this.speakingListeners) cb(speakingNow);
        }
      }, 140);
    } catch {
      // ignore AudioContext restriction
    }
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

    // Deterministic initiation: if a peer is in voice and we have no PC yet,
    // the lexicographically smaller peerId initiates so late presence updates always converge.
    for (const peer of activeVoicePeers) {
      if (!this.pcs.has(peer.peerId) && this.sync.localPeerId < peer.peerId) {
        void this.connectPeer(peer.peerId);
      }
    }
  }

  /** Attaches local audio tracks to a PeerConnection without duplicating senders. */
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
        pc.addTrack(track, this.localStream);
        added = true;
      }
    }
    return added;
  }

  private attachWebAudioFallback(remoteId: string, stream: MediaStream): void {
    if (!this.playbackCtx || this.fallbackNodes.has(remoteId)) return;
    try {
      if (this.playbackCtx.state === "suspended") {
        void this.playbackCtx.resume().catch(() => {});
      }
      const source = this.playbackCtx.createMediaStreamSource(stream);
      const gain = this.playbackCtx.createGain();
      gain.gain.value = this.state.deafened ? 0 : 1;
      source.connect(gain);
      gain.connect(this.playbackCtx.destination);
      this.fallbackNodes.set(remoteId, { source, gain });
    } catch {
      // ignore if Web Audio stream routing unsupported
    }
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
          rootCause: "Peer NAT traversal failed over STUN (possible symmetric mobile carrier CGNAT).",
          remediation: [
            "Automatic ICE restart is triggered once.",
            "If on strict cellular CGNAT, configure a TURN server in RTC_CONFIG.",
          ],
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
      const stream = e.streams[0] || new MediaStream([e.track]);
      this.remoteStreams.set(remoteId, stream);
      recordBreadcrumb("voice-track", `Received remote ${e.track.kind} from ${remoteId.slice(0, 6)}`);

      let audio = this.audioEls.get(remoteId);
      if (!audio) {
        audio = document.createElement("audio");
        audio.autoplay = true;
        audio.setAttribute("playsinline", "");
        audio.setAttribute("webkit-playsinline", "");
        (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
        audio.muted = this.state.deafened;
        audio.srcObject = stream;
        // Avoid display:none which causes some mobile browsers to skip remote audio decoding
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

      void audio
        .play()
        .then(() => {
          const fb = this.fallbackNodes.get(remoteId);
          if (fb) fb.gain.gain.value = 0;
        })
        .catch(() => {
          // Mobile autoplay blocked <audio>.play(): route through gesture-unlocked AudioContext + auto-unlock on next tap
          this.attachWebAudioFallback(remoteId, stream);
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
      await pc.setLocalDescription(offer);
      this.sync.sendRtcSignal(remoteId, "rtc-offer", pc.localDescription || offer);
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
        await pc.setLocalDescription(answer);
        this.sync.sendRtcSignal(msg.from, "rtc-answer", pc.localDescription || answer);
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
