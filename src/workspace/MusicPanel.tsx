import { useMemo, useState } from "react";
import {
  CloseIcon,
  MusicIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SkipNextIcon,
  SkipPrevIcon,
  TrashIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from "./doc-icons.tsx";
import { DotFieldImage, IconSwap, OvershootSwitch } from "./motion-primitives.tsx";
import {
  AUDIUS_GENRES,
  type MusicPlaylist,
  type MusicTrack,
  type MusicViewState,
} from "./music-engine.ts";

interface MusicPanelProps {
  open?: boolean;
  geniePhase?: "in" | "out";
  genieDy?: number;
  drawerRef?: React.RefObject<HTMLDivElement | null>;
  isMobileSheet?: boolean;
  music: MusicViewState | null;
  anySpeaking: boolean;
  onClose?: () => void;
  onTogglePlay: () => void;
  onSkipNext: () => void;
  onSkipPrev: () => void;
  onSeek: (sec: number) => void;
  onSetVolume: (vol: number) => void;
  onToggleMute: () => void;
  onToggleAutoDuck: () => void;
  onSyncAudio: () => void;
  onPlayTrack: (track: MusicTrack) => void;
  onSearchCatalog: (query: string) => void;
  onSelectGenre: (genreId: string) => void;
  onAddToQueue: (track: MusicTrack) => void;
  onRemoveFromQueue: (idx: number) => void;
  onClearQueue: () => void;
  onCreatePlaylist: (name: string) => void;
  onDeletePlaylist: (playlistId: string) => void;
  onAddTrackToPlaylist: (playlistId: string, track: MusicTrack) => void;
  onRemoveTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  onLoadPlaylistTracks: (playlistId: string) => Promise<MusicTrack[]>;
  onPlayPlaylist: (playlistId: string) => void;
}

type MusicStudioTab = "library" | "queue" | "playlists";

function formatTime(sec: number): string {
  const clean = Math.max(0, Math.floor(sec));
  const m = Math.floor(clean / 60);
  const s = clean % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function TrackRowMain({
  title,
  subtitle,
  coverUrl,
  className = "ws-track-row-main",
  titleClass = "ws-track-row-title",
  subtitleClass = "ws-track-row-artist",
  onClick,
}: {
  title: string;
  subtitle: string;
  coverUrl?: string;
  className?: string;
  titleClass?: string;
  subtitleClass?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={className} onClick={onClick}>
      <span className="ws-track-thumb">
        {coverUrl ? <DotFieldImage src={coverUrl} alt="" gridSize={4} /> : <MusicIcon size={12} />}
      </span>
      <span className="ws-track-row-text">
        <span className={titleClass}>{title}</span>
        <span className={subtitleClass}>{subtitle}</span>
      </span>
    </button>
  );
}

export function MusicPanel({
  open = true,
  geniePhase = "in",
  genieDy = -180,
  drawerRef,
  isMobileSheet = false,
  music,
  anySpeaking: _anySpeaking,
  onClose,
  onTogglePlay,
  onSkipNext,
  onSkipPrev,
  onSeek,
  onSetVolume,
  onToggleMute,
  onToggleAutoDuck,
  onSyncAudio,
  onPlayTrack,
  onSearchCatalog,
  onSelectGenre,
  onAddToQueue,
  onRemoveFromQueue,
  onClearQueue,
  onCreatePlaylist,
  onDeletePlaylist,
  onAddTrackToPlaylist,
  onRemoveTrackFromPlaylist,
  onLoadPlaylistTracks,
  onPlayPlaylist,
}: MusicPanelProps) {
  const [tab, setTab] = useState<MusicStudioTab>("library");
  const [query, setQuery] = useState("");
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);
  const [loadingPlaylistId, setLoadingPlaylistId] = useState<string | null>(null);
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);

  const userPlaylists = useMemo(
    () => (music ? music.playlists.filter((p) => p.source === "user") : []),
    [music]
  );

  const audiusPlaylists = useMemo(
    () => (music ? music.playlists.filter((p) => p.source === "audius") : []),
    [music]
  );

  const activePlaylist: MusicPlaylist | null = useMemo(() => {
    if (!music || !selectedPlaylistId) return null;
    return music.playlists.find((p) => p.id === selectedPlaylistId) || null;
  }, [music, selectedPlaylistId]);

  if (!isMobileSheet && !open) return null;

  if (!music) {
    return (
      <aside
        ref={drawerRef}
        className={
          isMobileSheet
            ? "ws-music-mobile-studio"
            : `ws-music-drawer ws-genie-music is-genie-${geniePhase}`
        }
        style={
          isMobileSheet ? undefined : ({ "--music-genie-dy": `${genieDy}px` } as React.CSSProperties)
        }
        role="dialog"
        aria-label="Room Music Studio"
      >
        <div className="ws-music-drawer-head">
          <div className="ws-crew-head-left">
            <h3 className="ws-crew-title">Music</h3>
            <span className="ws-crew-count">from Audius</span>
          </div>
          {onClose && (
            <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Close Music">
              <CloseIcon size={13} />
            </button>
          )}
        </div>
      </aside>
    );
  }

  const currentTrack = music.currentTrack;
  const pct = currentTrack
    ? Math.min(100, Math.max(0, (music.positionSec / Math.max(1, currentTrack.durationSec)) * 100))
    : 0;
  const volPct = (music.localMuted ? 0 : music.localVolume) * 100;

  const handleCreatePlaylistSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const clean = newPlaylistName.trim();
    if (!clean) return;
    onCreatePlaylist(clean);
    setNewPlaylistName("");
  };

  const handleOpenPlaylist = async (pl: MusicPlaylist): Promise<void> => {
    setSelectedPlaylistId(pl.id);
    if (pl.source === "audius" && pl.tracks.length === 0) {
      setLoadingPlaylistId(pl.id);
      try {
        await onLoadPlaylistTracks(pl.id);
      } finally {
        setLoadingPlaylistId(null);
      }
    }
  };

  return (
    <aside
      ref={drawerRef}
      className={
        isMobileSheet
          ? "ws-music-mobile-studio"
          : `ws-music-drawer ws-genie-music is-genie-${geniePhase}`
      }
      style={
        isMobileSheet ? undefined : ({ "--music-genie-dy": `${genieDy}px` } as React.CSSProperties)
      }
      role="dialog"
      aria-label="Room Music Studio"
    >
      <div className="ws-music-drawer-head">
        <div className="ws-crew-head-left">
          <h3 className="ws-crew-title">Music</h3>
          <span className="ws-crew-count">from Audius</span>
        </div>
        <div className="ws-tool-group">
          {music.autoplayBlocked && (
            <button type="button" className="ws-ctx-btn" onClick={onSyncAudio}>
              Sync Audio
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="ws-icon-btn"
              onClick={onClose}
              title="Close Music studio"
              aria-label="Close Music studio"
            >
              <CloseIcon size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Always-Visible Compact Now-Playing Deck */}
      <div className="ws-music-studio-deck">
        <div className="ws-music-now-row">
          <div className="ws-music-cover">
            {currentTrack?.coverUrl ? (
              <DotFieldImage
                src={currentTrack.coverUrl}
                alt={`${currentTrack.title} cover`}
              />
            ) : (
              <MusicIcon size={16} />
            )}
          </div>

          <div className="ws-music-meta">
            <div className="ws-music-title" title={currentTrack?.title || "Loading Audius"}>
              {currentTrack ? currentTrack.title : music.searching ? "Connecting to Audius..." : "Pick a track"}
            </div>
            <div className="ws-music-artist" title={currentTrack?.artist || "Audius"}>
              {currentTrack
                ? `${currentTrack.artist}${currentTrack.genre ? ` · ${currentTrack.genre}` : ""}`
                : "Streaming via Audius"}
            </div>
          </div>

          {music.playing && (
            <span className="ws-eq-bars" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
        </div>

        <div className="ws-music-scrub-row">
          <span className="ws-music-time">{formatTime(music.positionSec)}</span>
          <input
            type="range"
            className="ws-seek-slider"
            style={{ "--pct": `${pct}%` } as React.CSSProperties}
            min={0}
            max={currentTrack?.durationSec || 100}
            value={Math.floor(music.positionSec)}
            disabled={!currentTrack}
            aria-label="Track progress"
            onChange={(e) => onSeek(Number(e.target.value))}
          />
          <span className="ws-music-time">{formatTime(currentTrack?.durationSec || 0)}</span>
        </div>

        <div className="ws-music-controls-row">
          <div className="ws-tool-group">
            <button
              type="button"
              className="ws-icon-btn"
              disabled={!currentTrack}
              onClick={onSkipPrev}
              title="Previous track"
              aria-label="Previous track"
            >
              <SkipPrevIcon size={13} />
            </button>
            <button
              type="button"
              className="ws-icon-btn ws-music-play-btn"
              disabled={!currentTrack}
              onClick={onTogglePlay}
              title={music.playing ? "Pause" : "Play"}
              aria-label={music.playing ? "Pause" : "Play"}
            >
              <IconSwap swapKey={music.playing ? "pause" : "play"}>
                {music.playing ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
              </IconSwap>
            </button>
            <button
              type="button"
              className="ws-icon-btn"
              disabled={!currentTrack}
              onClick={onSkipNext}
              title="Next track"
              aria-label="Next track"
            >
              <SkipNextIcon size={13} />
            </button>
          </div>

          <div className="ws-music-vol-wrap">
            <button
              type="button"
              className={`ws-icon-btn ${music.localMuted ? "is-muted" : ""}`}
              onClick={onToggleMute}
              aria-label={music.localMuted ? "Unmute" : "Mute"}
            >
              <IconSwap swapKey={music.localMuted ? "muted" : "vol"}>
                {music.localMuted ? <VolumeMuteIcon size={13} /> : <VolumeIcon size={13} />}
              </IconSwap>
            </button>
            <input
              type="range"
              className="ws-vol-slider"
              style={{ "--pct": `${volPct}%` } as React.CSSProperties}
              min={0}
              max={1}
              step={0.05}
              value={music.localMuted ? 0 : music.localVolume}
              aria-label="Local volume"
              onChange={(e) => onSetVolume(Number(e.target.value))}
            />
          </div>

          <OvershootSwitch
            compact
            checked={music.autoDuck}
            onChange={() => onToggleAutoDuck()}
            label="Duck"
            title="Lower music automatically while speaking"
          />
        </div>

        {music.error && <div className="ws-music-error-note">{music.error}</div>}
      </div>

      {/* Studio Tabs: Library · Queue · Playlists */}
      <div className="ws-music-tabs" role="tablist" aria-label="Music sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "library"}
          className={`ws-music-tab ${tab === "library" ? "is-active" : ""}`}
          onClick={() => setTab("library")}
        >
          Discover ({music.catalog.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "queue"}
          className={`ws-music-tab ${tab === "queue" ? "is-active" : ""}`}
          onClick={() => setTab("queue")}
        >
          Queue ({music.queue.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "playlists"}
          className={`ws-music-tab ${tab === "playlists" ? "is-active" : ""}`}
          onClick={() => setTab("playlists")}
        >
          Playlists ({music.playlists.length})
        </button>
      </div>

      {/* Tab Content */}
      <div className="ws-music-studio-body">
        {tab === "library" && (
          <div className="ws-music-lib-view">
            <form
              className="ws-music-search-row"
              onSubmit={(e) => {
                e.preventDefault();
                onSearchCatalog(query);
              }}
            >
              <div className="ws-crew-search-shell ws-music-search-shell">
                <span className="ws-crew-search-icon" aria-hidden="true">
                  <SearchIcon size={13} />
                </span>
                <input
                  type="text"
                  className="ws-crew-search"
                  placeholder="Search Audius tracks, artists..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search Audius catalog"
                />
                {query && (
                  <button
                    type="button"
                    className="ws-crew-search-clear"
                    onClick={() => {
                      setQuery("");
                      onSelectGenre(music.activeGenre);
                    }}
                    aria-label="Clear music search"
                  >
                    <CloseIcon size={11} />
                  </button>
                )}
              </div>
              <button type="submit" className="ws-ctx-btn" disabled={music.searching}>
                {music.searching ? "..." : "Search"}
              </button>
            </form>

            {/* Instant Audius Genre Chips */}
            <div className="ws-music-genre-row" role="group" aria-label="Audius genres">
              {AUDIUS_GENRES.map((g) => {
                const active = !query.trim() && music.activeGenre === g.id;
                return (
                  <button
                    key={g.label}
                    type="button"
                    className={`ws-music-genre-chip ${active ? "is-active" : ""}`}
                    onClick={() => {
                      setQuery("");
                      onSelectGenre(g.id);
                    }}
                  >
                    {g.label}
                  </button>
                );
              })}
            </div>

            {music.searching && music.catalog.length === 0 ? (
              <div className="ws-crew-empty-hint">Loading tracks from Audius...</div>
            ) : music.catalog.length === 0 ? (
              <div className="ws-crew-empty-hint">
                No tracks loaded yet.{" "}
                <button
                  type="button"
                  className="ws-ctx-btn"
                  onClick={() => onSelectGenre(music.activeGenre)}
                >
                  Retry
                </button>
              </div>
            ) : (
              <div className="ws-music-track-list">
                {music.catalog.map((t) => {
                  const active = t.id === currentTrack?.id;
                  const menuOpen = playlistMenuTrackId === t.id;
                  return (
                    <div key={t.id} className={`ws-track-item-wrap ${active ? "is-playing" : ""}`}>
                      <TrackRowMain
                        title={t.title}
                        subtitle={`${t.artist} · ${formatTime(t.durationSec)}`}
                        coverUrl={t.coverUrl}
                        onClick={() => onPlayTrack(t)}
                      />

                      <div className="ws-track-row-actions">
                        <button
                          type="button"
                          className="ws-track-act-btn"
                          title="Add to room queue"
                          onClick={() => onAddToQueue(t)}
                        >
                          +Q
                        </button>
                        <button
                          type="button"
                          className={`ws-track-act-btn ${menuOpen ? "is-active" : ""}`}
                          title="Save to playlist"
                          onClick={() => setPlaylistMenuTrackId(menuOpen ? null : t.id)}
                        >
                          <PlusIcon size={11} />
                        </button>
                      </div>

                      {menuOpen && (
                        <div className="ws-track-pl-picker" role="menu">
                          <span className="ws-pop-label">SAVE TO PLAYLIST</span>
                          {userPlaylists.length === 0 ? (
                            <button
                              type="button"
                              className="ws-pop-item"
                              onClick={() => {
                                setPlaylistMenuTrackId(null);
                                setTab("playlists");
                              }}
                            >
                              <span>+ Create a playlist</span>
                            </button>
                          ) : (
                            userPlaylists.map((pl) => (
                              <button
                                key={pl.id}
                                type="button"
                                className="ws-pop-item"
                                onClick={() => {
                                  onAddTrackToPlaylist(pl.id, t);
                                  setPlaylistMenuTrackId(null);
                                }}
                              >
                                <span>{pl.name}</span>
                                <span className="ws-pop-hint">{pl.tracks.length}</span>
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "queue" && (
          <div className="ws-music-lib-view">
            <div className="ws-drawer-subhead">
              <span>UP NEXT IN THIS ROOM</span>
              {music.queue.length > 0 && (
                <button type="button" className="ws-ctx-btn" onClick={onClearQueue}>
                  Clear
                </button>
              )}
            </div>
            {music.queue.length === 0 ? (
              <div className="ws-crew-empty-hint">
                Queue is empty. Add Audius tracks from Discover or play a playlist.
              </div>
            ) : (
              <div className="ws-music-track-list">
                {music.queue.map((t, idx) => (
                  <div key={`${t.id}-${idx}`} className="ws-track-item-wrap">
                    <TrackRowMain
                      title={t.title}
                      subtitle={t.artist}
                      coverUrl={t.coverUrl}
                      onClick={() => onPlayTrack(t)}
                    />
                    <button
                      type="button"
                      className="ws-icon-btn"
                      onClick={() => onRemoveFromQueue(idx)}
                      title="Remove from queue"
                      aria-label={`Remove ${t.title} from queue`}
                    >
                      <CloseIcon size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "playlists" && (
          <div className="ws-music-lib-view">
            <form className="ws-music-search-row" onSubmit={handleCreatePlaylistSubmit}>
              <input
                type="text"
                className="ws-pop-input"
                placeholder="New playlist name..."
                value={newPlaylistName}
                maxLength={40}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                aria-label="New playlist name"
              />
              <button
                type="submit"
                className="ws-ctx-btn is-active"
                disabled={!newPlaylistName.trim()}
              >
                Create
              </button>
            </form>

            {activePlaylist ? (
              <div className="ws-pl-detail">
                <div className="ws-pl-detail-head">
                  <button
                    type="button"
                    className="ws-ctx-btn"
                    onClick={() => setSelectedPlaylistId(null)}
                  >
                    ← Back
                  </button>
                  <strong className="ws-pl-detail-title">{activePlaylist.name}</strong>
                  <button
                    type="button"
                    className="ws-ctx-btn is-active"
                    disabled={loadingPlaylistId === activePlaylist.id || (activePlaylist.source === "user" && activePlaylist.tracks.length === 0)}
                    onClick={() => onPlayPlaylist(activePlaylist.id)}
                  >
                    Play all
                  </button>
                </div>

                <div className="ws-pl-detail-sub">
                  <span>
                    {loadingPlaylistId === activePlaylist.id
                      ? "Loading tracks..."
                      : `${activePlaylist.tracks.length} tracks`}
                    {activePlaylist.source === "audius" ? " · Audius" : ""}
                  </span>
                  {activePlaylist.source === "user" && currentTrack && (
                    <button
                      type="button"
                      className="ws-ctx-btn"
                      onClick={() => onAddTrackToPlaylist(activePlaylist.id, currentTrack)}
                    >
                      + Add current
                    </button>
                  )}
                </div>

                {loadingPlaylistId === activePlaylist.id ? (
                  <div className="ws-crew-empty-hint">Fetching tracks from Audius...</div>
                ) : activePlaylist.tracks.length === 0 ? (
                  <div className="ws-crew-empty-hint">
                    {activePlaylist.source === "user"
                      ? "No tracks yet. Add tracks from Discover using the + button."
                      : "No streamable tracks found in this playlist."}
                  </div>
                ) : (
                  <div className="ws-music-track-list">
                    {activePlaylist.tracks.map((t) => (
                      <div key={t.id} className="ws-track-item-wrap">
                        <TrackRowMain
                          title={t.title}
                          subtitle={t.artist}
                          coverUrl={t.coverUrl}
                          onClick={() => onPlayTrack(t)}
                        />
                        {activePlaylist.source === "user" ? (
                          <button
                            type="button"
                            className="ws-icon-btn"
                            onClick={() => onRemoveTrackFromPlaylist(activePlaylist.id, t.id)}
                            title="Remove from playlist"
                            aria-label={`Remove ${t.title} from ${activePlaylist.name}`}
                          >
                            <CloseIcon size={11} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="ws-track-act-btn"
                            title="Add to room queue"
                            onClick={() => onAddToQueue(t)}
                          >
                            +Q
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="ws-music-track-list">
                {userPlaylists.length > 0 && (
                  <>
                    <span className="ws-pop-label">YOUR PLAYLISTS</span>
                    {userPlaylists.map((pl) => (
                      <div key={pl.id} className="ws-pl-card">
                        <button
                          type="button"
                          className="ws-pl-card-main"
                          onClick={() => void handleOpenPlaylist(pl)}
                        >
                          <span className="ws-pl-card-name">{pl.name}</span>
                          <span className="ws-pl-card-meta">
                            {pl.tracks.length} {pl.tracks.length === 1 ? "track" : "tracks"}
                          </span>
                        </button>
                        <div className="ws-track-row-actions">
                          <button
                            type="button"
                            className="ws-track-act-btn"
                            disabled={pl.tracks.length === 0}
                            title={`Play ${pl.name}`}
                            onClick={() => onPlayPlaylist(pl.id)}
                          >
                            <PlayIcon size={11} />
                          </button>
                          <button
                            type="button"
                            className="ws-icon-btn"
                            title={`Delete ${pl.name}`}
                            aria-label={`Delete playlist ${pl.name}`}
                            onClick={() => onDeletePlaylist(pl.id)}
                          >
                            <TrashIcon size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </>
                )}

                <span className="ws-pop-label ws-music-pl-section-lbl">
                  {music.loadingPlaylists ? "TRENDING ON AUDIUS..." : "TRENDING ON AUDIUS"}
                </span>
                {audiusPlaylists.length === 0 && !music.loadingPlaylists ? (
                  <div className="ws-crew-empty-hint">
                    Audius trending playlists unavailable right now.
                  </div>
                ) : (
                  audiusPlaylists.map((pl) => (
                    <div key={pl.id} className="ws-pl-card">
                      <TrackRowMain
                        title={pl.name}
                        subtitle={`${pl.trackCount || pl.tracks.length} tracks · Audius`}
                        coverUrl={pl.coverUrl}
                        className="ws-pl-card-main ws-pl-card-with-art"
                        titleClass="ws-pl-card-name"
                        subtitleClass="ws-pl-card-meta"
                        onClick={() => void handleOpenPlaylist(pl)}
                      />
                      <div className="ws-track-row-actions">
                        <button
                          type="button"
                          className="ws-track-act-btn"
                          title={`Play ${pl.name}`}
                          onClick={() => onPlayPlaylist(pl.id)}
                        >
                          <PlayIcon size={11} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
