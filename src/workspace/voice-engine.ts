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

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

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
  private audioCtx: AudioContext | null = null;
  private vadTimer = 0;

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

  async joinVoice(deviceId?: string): Promise<void> {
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
      for (const pc of this.pcs.values()) {
        for (const track of stream.getAudioTracks()) {
          pc.addTrack(track, stream);
        }
      }
    }

    // Negotiate with existing voice peers
    for (const peer of this.sync.peers) {
      if (peer.peerId !== this.sync.localPeerId && peer.inVoice) {
        await this.connectPeer(peer.peerId);
      }
    }
  }

  leaveVoice(): void {
    window.clearInterval(this.vadTimer);
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop();
      this.localStream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    for (const pc of this.pcs.values()) pc.close();
    this.pcs.clear();
    for (const el of this.audioEls.values()) {
      el.pause();
      el.srcObject = null;
      el.remove();
    }
    this.audioEls.clear();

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
      try {
        await el.play();
      } catch {
        anyBlocked = true;
      }
    }
    this.patchState({ autoplayBlocked: anyBlocked });
  }

  private startVad(stream: MediaStream): void {
    window.clearInterval(this.vadTimer);
    if (this.audioCtx) void this.audioCtx.close();

    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      this.audioCtx = ctx;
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
    const activeIds = new Set(peers.filter((p) => p.inVoice).map((p) => p.peerId));
    for (const [peerId, pc] of this.pcs.entries()) {
      if (!activeIds.has(peerId)) {
        pc.close();
        this.pcs.delete(peerId);
        const el = this.audioEls.get(peerId);
        if (el) {
          el.pause();
          el.srcObject = null;
          el.remove();
          this.audioEls.delete(peerId);
        }
      }
    }
  }

  private ensurePeerConnection(remoteId: string): RTCPeerConnection {
    let pc = this.pcs.get(remoteId);
    if (pc) return pc;

    pc = new RTCPeerConnection(RTC_CONFIG);
    this.pcs.set(remoteId, pc);

    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sync.sendRtcSignal(remoteId, "rtc-ice", e.candidate.toJSON());
      }
    };

    pc.ontrack = (e) => {
      const stream = e.streams[0];
      if (!stream) return;
      let audio = this.audioEls.get(remoteId);
      if (!audio) {
        audio = document.createElement("audio");
        audio.autoplay = true;
        audio.muted = this.state.deafened;
        audio.srcObject = stream;
        audio.style.display = "none";
        document.body.appendChild(audio);
        this.audioEls.set(remoteId, audio);
      } else {
        audio.srcObject = stream;
      }
      void audio.play().catch(() => {
        this.patchState({ autoplayBlocked: true });
      });
    };

    return pc;
  }

  private async connectPeer(remoteId: string): Promise<void> {
    if (this.pcs.has(remoteId)) return;
    const pc = this.ensurePeerConnection(remoteId);
    try {
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      this.sync.sendRtcSignal(remoteId, "rtc-offer", offer);
    } catch {
      // ignore offer errors
    }
  }

  private async handleRtcSignal(msg: RtcSignalMessage): Promise<void> {
    if (!this.state.joined) return;
    const pc = this.ensurePeerConnection(msg.from);
    try {
      if (msg.type === "rtc-offer") {
        const desc = msg.payload as RTCSessionDescriptionInit;
        const polite = this.sync.localPeerId < msg.from;
        if (pc.signalingState !== "stable" && !polite) return;
        await pc.setRemoteDescription(new RTCSessionDescription(desc));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sync.sendRtcSignal(msg.from, "rtc-answer", answer);
      } else if (msg.type === "rtc-answer") {
        const desc = msg.payload as RTCSessionDescriptionInit;
        if (pc.signalingState === "have-local-offer") {
          await pc.setRemoteDescription(new RTCSessionDescription(desc));
        }
      } else if (msg.type === "rtc-ice") {
        const cand = msg.payload as RTCIceCandidateInit;
        if (cand) {
          await pc.addIceCandidate(new RTCIceCandidate(cand));
        }
      }
    } catch {
      // ignore signalling mismatch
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
