import * as Y from "yjs";
import type { OrbitSyncClient } from "./sync-client.ts";

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  source: "audius";
  genre?: string;
  mood?: string;
  streamUrl: string;
  coverUrl?: string;
  permalink?: string;
  durationSec: number;
}

export interface MusicPlaylist {
  id: string;
  name: string;
  tracks: MusicTrack[];
  coverUrl?: string;
  trackCount?: number;
  source: "user" | "audius";
  audiusId?: string;
}

export interface MusicViewState {
  currentTrack: MusicTrack | null;
  playing: boolean;
  positionSec: number;
  queue: MusicTrack[];
  playlists: MusicPlaylist[];
  djOnly: boolean;
  localVolume: number;
  localMuted: boolean;
  autoDuck: boolean;
  autoplayBlocked: boolean;
  catalog: MusicTrack[];
  activeGenre: string;
  searching: boolean;
  loadingPlaylists: boolean;
  error: string | null;
}

export const AUDIUS_GENRES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "", label: "Trending" },
  { id: "Lo-Fi", label: "Lo-Fi" },
  { id: "Ambient", label: "Ambient" },
  { id: "Electronic", label: "Electronic" },
  { id: "Hip-Hop/Rap", label: "Hip-Hop" },
  { id: "Jazz", label: "Jazz" },
];

const AUDIUS_API_BASE = "https://api.audius.co/v1";
const AUDIUS_APP = "ORBIT";
const PLAYLIST_STORAGE_KEY = "orbit_audius_playlists_v1";

interface RawAudiusTrack {
  id?: string;
  title?: string;
  duration?: number;
  genre?: string;
  mood?: string;
  permalink?: string;
  is_stream_gated?: boolean;
  access?: { stream?: boolean };
  artwork?: { "150x150"?: string; "480x480"?: string };
  user?: { name?: string };
}

interface RawAudiusPlaylist {
  id?: string;
  playlist_name?: string;
  track_count?: number;
  artwork?: { "150x150"?: string; "480x480"?: string };
}

function mapAudiusTrack(raw: RawAudiusTrack): MusicTrack | null {
  if (!raw || !raw.id || !raw.title) return null;
  if (raw.is_stream_gated === true || raw.access?.stream === false) return null;
  const coverUrl = raw.artwork?.["480x480"] || raw.artwork?.["150x150"] || undefined;
  return {
    id: `audius:${raw.id}`,
    title: raw.title.trim(),
    artist: raw.user?.name?.trim() || "Audius Artist",
    source: "audius",
    genre: raw.genre || undefined,
    mood: raw.mood || undefined,
    streamUrl: `${AUDIUS_API_BASE}/tracks/${encodeURIComponent(raw.id)}/stream?app_name=${AUDIUS_APP}`,
    coverUrl,
    permalink: raw.permalink ? `https://audius.co${raw.permalink}` : undefined,
    durationSec: Math.max(15, Math.round(Number(raw.duration || 180))),
  };
}

function isValidAudiusTrack(value: unknown): value is MusicTrack {
  if (!value || typeof value !== "object") return false;
  const t = value as Partial<MusicTrack>;
  return t.source === "audius" && typeof t.id === "string" && typeof t.streamUrl === "string" && t.streamUrl.length > 0;
}

function loadUserPlaylists(): MusicPlaylist[] {
  try {
    const raw = localStorage.getItem(PLAYLIST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MusicPlaylist[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.tracks))
      .map((p) => ({
        ...p,
        source: "user" as const,
        tracks: p.tracks.filter(isValidAudiusTrack),
      }));
  } catch {
    return [];
  }
}

function saveUserPlaylists(playlists: MusicPlaylist[]): void {
  try {
    const onlyUser = playlists.filter((p) => p.source === "user");
    localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(onlyUser));
  } catch {
    // ignore storage errors
  }
}

type MusicListener = (state: MusicViewState) => void;

export class OrbitMusicEngine {
  private readonly musicMap: Y.Map<unknown>;
  private listeners = new Set<MusicListener>();

  private audioEl: HTMLAudioElement;
  private tickTimer = 0;

  private localVolume = 0.65;
  private localMuted = false;
  private autoDuck = true;
  private voiceActive = false;
  private autoplayBlocked = false;

  private catalog: MusicTrack[] = [];
  private activeGenre = "";
  private searching = false;
  private loadingPlaylists = false;
  private audiusPlaylists: MusicPlaylist[] = [];
  private userPlaylists: MusicPlaylist[] = loadUserPlaylists();
  private error: string | null = null;
  private consecutiveErrors = 0;
  private destroyed = false;
  private durationCache = new Map<string, number>();

  constructor(sync: OrbitSyncClient) {
    this.musicMap = sync.ydoc.getMap("music");
    this.audioEl = document.createElement("audio");
    this.audioEl.crossOrigin = "anonymous";
    this.audioEl.preload = "metadata";

    // Sanitize any legacy non-Audius tracks cached in IndexedDB rooms
    const existingTrack = this.musicMap.get("track");
    if (existingTrack && !isValidAudiusTrack(existingTrack)) {
      this.musicMap.delete("track");
      this.musicMap.set("playing", false);
      this.musicMap.set("offsetSec", 0);
    }
    const existingQueue = this.musicMap.get("queue");
    if (Array.isArray(existingQueue)) {
      const cleanQueue = existingQueue.filter(isValidAudiusTrack);
      if (cleanQueue.length !== existingQueue.length) {
        this.musicMap.set("queue", cleanQueue);
      }
    } else {
      this.musicMap.set("queue", []);
    }
    if (!this.musicMap.has("playing")) {
      this.musicMap.set("playing", false);
      this.musicMap.set("startedAt", Date.now());
      this.musicMap.set("offsetSec", 0);
      this.musicMap.set("djOnly", false);
    }

    this.musicMap.observe(this.handleMapChange);

    this.audioEl.addEventListener("loadedmetadata", () => {
      this.consecutiveErrors = 0;
      const snap = this.snapshot();
      if (snap.currentTrack && Number.isFinite(this.audioEl.duration) && this.audioEl.duration > 1) {
        const realDur = Math.round(this.audioEl.duration);
        this.durationCache.set(snap.currentTrack.id, realDur);
        if (Math.abs(snap.currentTrack.durationSec - realDur) > 1) {
          this.musicMap.set("track", { ...snap.currentTrack, durationSec: realDur });
        }
        this.emit();
      }
    });

    this.audioEl.addEventListener("playing", () => {
      this.consecutiveErrors = 0;
      if (this.error) {
        this.error = null;
        this.emit();
      }
    });

    this.audioEl.addEventListener("ended", () => this.skipNext());

    this.audioEl.addEventListener("error", () => {
      const snap = this.snapshot();
      if (!snap.playing) return;
      this.consecutiveErrors += 1;
      if (this.consecutiveErrors >= 3) {
        this.error = "Unable to stream from Audius right now. Try another track.";
        this.musicMap.set("playing", false);
        this.emit();
        return;
      }
      this.error = "Track stream unavailable — skipping to next Audius track.";
      this.emit();
      this.skipNext();
    });

    this.tickTimer = window.setInterval(() => this.syncPlaybackClock(), 450);

    // Immediately populate from Audius trending tracks & playlists
    void this.fetchAudiusCatalog("", "");
    void this.fetchAudiusPlaylists();
  }

  subscribe(cb: MusicListener): () => void {
    this.listeners.add(cb);
    cb(this.snapshot());
    return () => this.listeners.delete(cb);
  }

  snapshot(): MusicViewState {
    const rawTrack = this.musicMap.get("track");
    const baseTrack: MusicTrack | null = isValidAudiusTrack(rawTrack)
      ? rawTrack
      : this.catalog[0] || null;
    const cachedDur = baseTrack ? this.durationCache.get(baseTrack.id) : undefined;
    const track = baseTrack && cachedDur ? { ...baseTrack, durationSec: cachedDur } : baseTrack;

    const playing = Boolean(this.musicMap.get("playing") && track);
    const startedAt = Number(this.musicMap.get("startedAt") || Date.now());
    const offsetSec = Number(this.musicMap.get("offsetSec") || 0);
    const rawQueue = this.musicMap.get("queue");
    const queue = Array.isArray(rawQueue) ? rawQueue.filter(isValidAudiusTrack) : [];
    const djOnly = Boolean(this.musicMap.get("djOnly"));

    const rawPos = playing ? offsetSec + Math.max(0, (Date.now() - startedAt) / 1000) : offsetSec;
    const positionSec = track ? Math.min(track.durationSec || 180, rawPos) : 0;

    return {
      currentTrack: track,
      playing,
      positionSec,
      queue,
      playlists: [...this.userPlaylists, ...this.audiusPlaylists],
      djOnly,
      localVolume: this.localVolume,
      localMuted: this.localMuted,
      autoDuck: this.autoDuck,
      autoplayBlocked: this.autoplayBlocked,
      catalog: this.catalog,
      activeGenre: this.activeGenre,
      searching: this.searching,
      loadingPlaylists: this.loadingPlaylists,
      error: this.error,
    };
  }

  private emit(): void {
    if (this.destroyed) return;
    const snap = this.snapshot();
    for (const cb of this.listeners) cb(snap);
  }

  private handleMapChange = (): void => {
    this.applyPlaybackState();
    this.emit();
  };

  setVoiceDucking(active: boolean): void {
    this.voiceActive = active;
    this.updateGains();
  }

  setLocalVolume(vol: number): void {
    this.localVolume = Math.max(0, Math.min(1, vol));
    this.updateGains();
    this.emit();
  }

  toggleLocalMute(): void {
    this.localMuted = !this.localMuted;
    this.updateGains();
    this.emit();
  }

  toggleAutoDuck(): void {
    this.autoDuck = !this.autoDuck;
    this.updateGains();
    this.emit();
  }

  playTrack(track: MusicTrack): void {
    if (!isValidAudiusTrack(track)) return;
    this.autoplayBlocked = false;
    this.error = null;
    this.consecutiveErrors = 0;
    this.musicMap.doc?.transact(() => {
      this.musicMap.set("track", track);
      this.musicMap.set("offsetSec", 0);
      this.musicMap.set("startedAt", Date.now());
      this.musicMap.set("playing", true);
    });
  }

  togglePlayPause(): void {
    const snap = this.snapshot();
    if (!snap.currentTrack) return;
    this.autoplayBlocked = false;
    this.error = null;
    this.consecutiveErrors = 0;
    this.musicMap.doc?.transact(() => {
      if (snap.playing) {
        this.musicMap.set("offsetSec", snap.positionSec);
        this.musicMap.set("playing", false);
      } else {
        if (!isValidAudiusTrack(this.musicMap.get("track"))) {
          this.musicMap.set("track", snap.currentTrack);
        }
        this.musicMap.set("startedAt", Date.now());
        this.musicMap.set("playing", true);
      }
    });
  }

  seek(targetSec: number): void {
    const snap = this.snapshot();
    if (!snap.currentTrack) return;
    const clamped = Math.max(0, Math.min(snap.currentTrack.durationSec, targetSec));
    this.musicMap.doc?.transact(() => {
      this.musicMap.set("offsetSec", clamped);
      this.musicMap.set("startedAt", Date.now());
    });
  }

  addToQueue(track: MusicTrack): void {
    if (!isValidAudiusTrack(track)) return;
    const queue = this.snapshot().queue.slice();
    queue.push(track);
    this.musicMap.set("queue", queue);
  }

  removeFromQueue(index: number): void {
    const queue = this.snapshot().queue.slice();
    if (index < 0 || index >= queue.length) return;
    queue.splice(index, 1);
    this.musicMap.set("queue", queue);
  }

  clearQueue(): void {
    this.musicMap.set("queue", []);
  }

  createPlaylist(name: string): MusicPlaylist | null {
    const clean = name.trim();
    if (!clean) return null;
    const pl: MusicPlaylist = {
      id: `pl:user:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      tracks: [],
      source: "user",
    };
    this.userPlaylists = [...this.userPlaylists, pl];
    saveUserPlaylists(this.userPlaylists);
    this.emit();
    return pl;
  }

  deletePlaylist(playlistId: string): void {
    this.userPlaylists = this.userPlaylists.filter((p) => p.id !== playlistId);
    saveUserPlaylists(this.userPlaylists);
    this.emit();
  }

  addTrackToPlaylist(playlistId: string, track: MusicTrack): void {
    if (!isValidAudiusTrack(track)) return;
    this.userPlaylists = this.userPlaylists.map((p) => {
      if (p.id !== playlistId) return p;
      if (p.tracks.some((t) => t.id === track.id)) return p;
      return { ...p, tracks: [...p.tracks, track] };
    });
    saveUserPlaylists(this.userPlaylists);
    this.emit();
  }

  removeTrackFromPlaylist(playlistId: string, trackId: string): void {
    this.userPlaylists = this.userPlaylists.map((p) => {
      if (p.id !== playlistId) return p;
      return { ...p, tracks: p.tracks.filter((t) => t.id !== trackId) };
    });
    saveUserPlaylists(this.userPlaylists);
    this.emit();
  }

  async loadAudiusPlaylistTracks(playlistId: string): Promise<MusicTrack[]> {
    const target = this.audiusPlaylists.find((p) => p.id === playlistId);
    if (!target || !target.audiusId) return [];
    if (target.tracks.length > 0) return target.tracks;

    try {
      const res = await fetch(
        `${AUDIUS_API_BASE}/playlists/${encodeURIComponent(target.audiusId)}/tracks?app_name=${AUDIUS_APP}`
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: RawAudiusTrack[] };
      const tracks = (json.data || [])
        .map(mapAudiusTrack)
        .filter((t): t is MusicTrack => t !== null);
      this.audiusPlaylists = this.audiusPlaylists.map((p) =>
        p.id === playlistId ? { ...p, tracks, trackCount: tracks.length } : p
      );
      this.emit();
      return tracks;
    } catch {
      this.error = "Couldn't load that Audius playlist right now.";
      this.emit();
      return [];
    }
  }

  async playPlaylist(playlistId: string): Promise<void> {
    const userPl = this.userPlaylists.find((p) => p.id === playlistId);
    const tracks = userPl
      ? userPl.tracks
      : await this.loadAudiusPlaylistTracks(playlistId);
    if (tracks.length === 0) return;
    const [first, ...rest] = tracks;
    this.autoplayBlocked = false;
    this.error = null;
    this.consecutiveErrors = 0;
    this.musicMap.doc?.transact(() => {
      this.musicMap.set("track", first);
      this.musicMap.set("queue", rest);
      this.musicMap.set("offsetSec", 0);
      this.musicMap.set("startedAt", Date.now());
      this.musicMap.set("playing", true);
    });
  }

  skipNext(): void {
    const snap = this.snapshot();
    const idx = snap.currentTrack
      ? this.catalog.findIndex((t) => t.id === snap.currentTrack!.id)
      : -1;
    const fallbackNext =
      this.catalog.length > 0
        ? this.catalog[(idx + 1 + this.catalog.length) % this.catalog.length]
        : null;
    const queue = snap.queue.slice();
    const next = queue.shift() || fallbackNext;
    if (!next) return;
    this.musicMap.doc?.transact(() => {
      this.musicMap.set("queue", queue);
      this.musicMap.set("track", next);
      this.musicMap.set("offsetSec", 0);
      this.musicMap.set("startedAt", Date.now());
      this.musicMap.set("playing", true);
    });
  }

  skipPrev(): void {
    const snap = this.snapshot();
    if (!snap.currentTrack) return;
    if (snap.positionSec > 4) {
      this.seek(0);
      return;
    }
    const idx = this.catalog.findIndex((t) => t.id === snap.currentTrack!.id);
    const prev =
      this.catalog.length > 0
        ? this.catalog[(idx - 1 + this.catalog.length) % this.catalog.length]
        : null;
    if (prev) this.playTrack(prev);
  }

  toggleDjOnly(): void {
    this.musicMap.set("djOnly", !this.musicMap.get("djOnly"));
  }

  syncAudioClick(): void {
    this.autoplayBlocked = false;
    this.applyPlaybackState();
    this.emit();
  }

  async fetchAudiusCatalog(query = "", genre = this.activeGenre): Promise<void> {
    const clean = query.trim();
    this.searching = true;
    this.error = null;
    if (!clean) this.activeGenre = genre;
    this.emit();

    try {
      let url: string;
      if (clean) {
        url = `${AUDIUS_API_BASE}/tracks/search?query=${encodeURIComponent(clean)}&app_name=${AUDIUS_APP}&limit=18`;
      } else if (genre) {
        url = `${AUDIUS_API_BASE}/tracks/trending?genre=${encodeURIComponent(genre)}&app_name=${AUDIUS_APP}&limit=18`;
      } else {
        url = `${AUDIUS_API_BASE}/tracks/trending?app_name=${AUDIUS_APP}&limit=18`;
      }

      const res = await fetch(url);
      if (!res.ok) throw new Error(`Audius API error (${res.status})`);
      const json = (await res.json()) as { data?: RawAudiusTrack[] };
      const tracks = (json.data || [])
        .map(mapAudiusTrack)
        .filter((t): t is MusicTrack => t !== null);

      this.catalog = tracks;

      // Seed the room's initial track/queue once if empty
      if (tracks.length > 0 && !isValidAudiusTrack(this.musicMap.get("track"))) {
        this.musicMap.doc?.transact(() => {
          this.musicMap.set("track", tracks[0]);
          const q = this.musicMap.get("queue");
          if (!Array.isArray(q) || q.length === 0) {
            this.musicMap.set("queue", tracks.slice(1, 6));
          }
        });
      }
      if (tracks.length === 0) {
        this.error = clean
          ? `No streamable Audius tracks found for "${clean}".`
          : "No tracks returned from Audius.";
      }
    } catch {
      this.error = "Could not reach Audius. Check your connection and retry.";
    } finally {
      this.searching = false;
      this.emit();
    }
  }

  async fetchAudiusPlaylists(): Promise<void> {
    this.loadingPlaylists = true;
    this.emit();
    try {
      const res = await fetch(
        `${AUDIUS_API_BASE}/playlists/trending?app_name=${AUDIUS_APP}&limit=6`
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: RawAudiusPlaylist[] };
      this.audiusPlaylists = (json.data || [])
        .filter((p) => Boolean(p && p.id && p.playlist_name))
        .map<MusicPlaylist>((p) => ({
          id: `pl:audius:${p.id}`,
          audiusId: p.id!,
          name: String(p.playlist_name).trim(),
          tracks: [],
          trackCount: Number(p.track_count || 0),
          coverUrl: p.artwork?.["150x150"] || p.artwork?.["480x480"] || undefined,
          source: "audius",
        }));
    } catch {
      // Keep user playlists available even if trending playlists fail
    } finally {
      this.loadingPlaylists = false;
      this.emit();
    }
  }

  private effectiveGain(): number {
    if (this.localMuted) return 0;
    const duckFactor = this.autoDuck && this.voiceActive ? 0.48 : 1.0;
    return this.localVolume * duckFactor;
  }

  private updateGains(): void {
    this.audioEl.volume = this.effectiveGain();
  }

  private applyPlaybackState(): void {
    const snap = this.snapshot();
    if (!snap.playing || !snap.currentTrack?.streamUrl) {
      this.audioEl.pause();
      return;
    }

    const targetHref = snap.currentTrack.streamUrl;
    if (this.audioEl.src !== targetHref) {
      this.audioEl.src = targetHref;
    }
    this.updateGains();
    if (Math.abs(this.audioEl.currentTime - snap.positionSec) > 0.75) {
      try {
        this.audioEl.currentTime = snap.positionSec;
      } catch {
        // Wait for metadata before seeking
      }
    }
    void this.audioEl.play().catch(() => {
      this.autoplayBlocked = true;
      this.emit();
    });
  }

  private syncPlaybackClock(): void {
    const snap = this.snapshot();
    if (!snap.playing || !snap.currentTrack) return;
    if (snap.positionSec >= snap.currentTrack.durationSec) {
      this.skipNext();
      return;
    }
    if (!this.audioEl.paused && Math.abs(this.audioEl.currentTime - snap.positionSec) > 0.75) {
      try {
        this.audioEl.currentTime = snap.positionSec;
      } catch {
        // ignore
      }
    }
    this.emit();
  }

  destroy(): void {
    this.destroyed = true;
    window.clearInterval(this.tickTimer);
    this.musicMap.unobserve(this.handleMapChange);
    this.audioEl.pause();
    this.audioEl.src = "";
    this.listeners.clear();
  }
}
