import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  claimPlanetOwnership,
  clearAllLocalOrbitData,
  createPlanet,
  getLocalIdentity,
  isPlanetHost,
  touchPlanetActivity,
  updateLocalCallsign,
  upsertPlanet,
  type PlanetCategory,
  type PlanetRecord,
} from "../planet-store.ts";
import type { BoardExportHandle } from "./BoardPanel.tsx";

const LazyBoardPanel = lazy(() =>
  import("./BoardPanel.tsx").then((m) => ({ default: m.BoardPanel }))
);
import { ChatPanel } from "./ChatPanel.tsx";
import { CrewDrawer, type CrewPermission } from "./CrewDrawer.tsx";
import { CUSTOM_PRESETS, CustomWorkspaceStage, type CustomPresetId } from "./CustomWorkspaceStage.tsx";
import {
  ChatIcon,
  CloseIcon,
  CrewIcon,
  DashboardIcon,
  ExportIcon,
  ImportIcon,
  LockIcon,
  MoonIcon,
  MusicIcon,
  OrbitIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PublishIcon,
  SaveIcon,
  ShareIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SunIcon,
  SwapIcon,
} from "./doc-icons.tsx";
import { getTheme, subscribeTheme, toggleTheme, type OrbitTheme } from "../theme.ts";
import { DocPanel, type DocExportHandle } from "./DocPanel.tsx";
import {
  buildDocxBlob,
  buildOrbitSnapshot,
  buildStandaloneHtml,
  downloadBlob,
  exportAllZipBundle,
  formatChatTranscript,
  parseOrbitSnapshotFile,
  readChatEntries,
} from "./export-import.ts";
import { OrbitMusicEngine, type MusicViewState } from "./music-engine.ts";
import { MusicPanel } from "./MusicPanel.tsx";
import {
  IconSwap,
  StackingBanners,
  TextMorph,
  type StackingBannerItem,
} from "./motion-primitives.tsx";
import { attachRoomActivityTracker } from "./room-context.ts";
import { OrbitSyncClient, type ConnectionMode, type PeerPresence } from "./sync-client.ts";
import { OrbitVoiceEngine, type VoiceState } from "./voice-engine.ts";
import { WorkspaceModals, type WorkspaceModalKind } from "./WorkspaceModals.tsx";
import "./workspace.css";

export type PanelId = "doc" | "board" | "chat";
export type LayoutPreset = "focus" | "split" | "command" | "custom";
type RailFlyoutKind = "visibility" | "crew" | "music" | "export" | "import" | "telemetry" | null;
const RAIL_COLLAPSED_KEY = "orbit_ws_rail_collapsed";

interface SavedLayoutPrefs {
  preset: LayoutPreset;
  order: PanelId[];
  commandWeights: Record<PanelId, number>;
  splitWeights: { doc: number; board: number };
}

const LAYOUT_PREF_KEY = "orbit_ws_layout_v3";

function loadLayoutPrefs(): SavedLayoutPrefs {
  try {
    const raw = localStorage.getItem(LAYOUT_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedLayoutPrefs>;
      if (
        parsed.preset &&
        Array.isArray(parsed.order) &&
        parsed.commandWeights &&
        parsed.splitWeights
      ) {
        return {
          preset: parsed.preset,
          order: parsed.order as PanelId[],
          commandWeights: parsed.commandWeights as Record<PanelId, number>,
          splitWeights: parsed.splitWeights,
        };
      }
    }
  } catch {
    // ignore
  }
  return {
    preset: "command",
    order: ["doc", "board", "chat"],
    commandWeights: { doc: 37, board: 40, chat: 23 },
    splitWeights: { doc: 48, board: 52 },
  };
}

function visiblePanelsForPreset(preset: LayoutPreset, order: PanelId[]): PanelId[] {
  if (preset === "focus") return [order[0] || "doc"];
  if (preset === "split") return order.filter((p) => p !== "chat");
  if (preset === "custom") return order;
  return order;
}

export interface WorkspaceAppProps {
  initialPlanet: PlanetRecord;
  signedInUser: string | null;
  onExitHome: () => void;
  onOpenDashboard: () => void;
  onSwitchPlanet: (slug: string) => void;
  onAuthUpdated: (handle: string) => void;
}

export function WorkspaceApp({
  initialPlanet,
  signedInUser,
  onExitHome,
  onOpenDashboard,
  onSwitchPlanet,
  onAuthUpdated,
}: WorkspaceAppProps) {
  const [planet, setPlanet] = useState<PlanetRecord>(initialPlanet);
  const [callsign, setCallsign] = useState<string>(() => getLocalIdentity().callsign);
  const [layout, setLayout] = useState<SavedLayoutPrefs>(() => loadLayoutPrefs());
  const [mobileTab, setMobileTab] = useState<PanelId | "music">("doc");
  const [isMobile, setIsMobile] = useState<boolean>(() => window.innerWidth <= 860);

  const [connMode, setConnMode] = useState<ConnectionMode>("p2p-local");
  const [peers, setPeers] = useState<PeerPresence[]>([]);
  const [voice, setVoice] = useState<VoiceState | null>(null);
  const [music, setMusic] = useState<MusicViewState | null>(null);

  const [railFlyout, setRailFlyout] = useState<RailFlyoutKind>(null);
  const [renderedFlyout, setRenderedFlyout] = useState<RailFlyoutKind>(null);
  const [flyoutPhase, setFlyoutPhase] = useState<"in" | "out">("in");
  const [genieBounceBtn, setGenieBounceBtn] = useState<RailFlyoutKind>(null);
  const [crewGenieDy, setCrewGenieDy] = useState(-260);
  const [musicGenieDy, setMusicGenieDy] = useState(-210);
  const flyoutCloseTimerRef = useRef<number>(0);
  const genieBounceTimerRef = useRef<number>(0);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [theme, setTheme] = useState<OrbitTheme>(() => getTheme());
  const [customPreset, setCustomPreset] = useState<CustomPresetId>(() => {
    try {
      const saved = localStorage.getItem("orbit_ws_custom_preset_v1");
      if (saved === "studio" || saved === "grid" || saved === "floating" || saved === "writer" || saved === "board-audio") {
        return saved;
      }
    } catch {
      // ignore
    }
    return "studio";
  });
  const [customPresetNonce, setCustomPresetNonce] = useState(0);
  const [confirmClearData, setConfirmClearData] = useState(false);

  const [captainPeerId, setCaptainPeerId] = useState<string | null>(null);
  const [crewPermissions, setCrewPermissions] = useState<Record<string, CrewPermission>>({});
  const [kickedState, setKickedState] = useState<{ kicked: boolean; by: string }>({
    kicked: false,
    by: "",
  });

  const [modal, setModal] = useState<WorkspaceModalKind>(null);
  const [unreadChat, setUnreadChat] = useState(0);
  const [banners, setBanners] = useState<StackingBannerItem[]>([]);
  const [docAiBusy, setDocAiBusy] = useState(false);
  const [boardAiBusy, setBoardAiBusy] = useState(false);
  const [chatAiBusy, setChatAiBusy] = useState(false);
  const [importingBusy, setImportingBusy] = useState(false);
  const [titleDraft, setTitleDraft] = useState(initialPlanet.title);

  const dismissBanner = useCallback((id: string) => {
    setBanners((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const setBannerNote = useCallback(
    (text: string, tone: "info" | "cobalt" = "info") => {
      if (!text) return;
      const id = `bnr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      setBanners((prev) => [{ id, text, tone }, ...prev].slice(0, 4));
      window.setTimeout(() => {
        dismissBanner(id);
      }, 4200);
    },
    [dismissBanner]
  );

  const docRef = useRef<DocExportHandle | null>(null);
  const boardRef = useRef<BoardExportHandle | null>(null);

  const orbitImportRef = useRef<HTMLInputElement | null>(null);
  const docxImportRef = useRef<HTMLInputElement | null>(null);
  const excalImportRef = useRef<HTMLInputElement | null>(null);
  const pdfImportRef = useRef<HTMLInputElement | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const topbarRef = useRef<HTMLElement | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const crewBtnRef = useRef<HTMLButtonElement | null>(null);
  const musicBtnRef = useRef<HTMLButtonElement | null>(null);
  const railReopenRef = useRef<HTMLButtonElement | null>(null);
  const crewDrawerRef = useRef<HTMLDivElement | null>(null);
  const musicDrawerRef = useRef<HTMLDivElement | null>(null);

  const triggerGenieBounce = useCallback((kind: RailFlyoutKind) => {
    window.clearTimeout(genieBounceTimerRef.current);
    setGenieBounceBtn(kind);
    genieBounceTimerRef.current = window.setTimeout(() => {
      setGenieBounceBtn((cur) => (cur === kind ? null : cur));
    }, 320);
  }, []);

  const closeRailFlyout = useCallback(() => {
    setConfirmClearData(false);
    setRailFlyout(null);
    if (!renderedFlyout) return;
    triggerGenieBounce(renderedFlyout);
    setFlyoutPhase("out");
    window.clearTimeout(flyoutCloseTimerRef.current);
    flyoutCloseTimerRef.current = window.setTimeout(() => {
      setRenderedFlyout(null);
    }, 280);
  }, [renderedFlyout, triggerGenieBounce]);

  const toggleRailFlyout = useCallback(
    (kind: Exclude<RailFlyoutKind, null>) => {
      setConfirmClearData(false);
      if (railFlyout === kind) {
        closeRailFlyout();
        return;
      }
      window.clearTimeout(flyoutCloseTimerRef.current);
      setRailFlyout(kind);
      setRenderedFlyout(kind);
      setFlyoutPhase("in");
      triggerGenieBounce(kind);
    },
    [railFlyout, closeRailFlyout, triggerGenieBounce]
  );

  useEffect(() => {
    return () => {
      window.clearTimeout(flyoutCloseTimerRef.current);
      window.clearTimeout(genieBounceTimerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    if (renderedFlyout === "crew") {
      const btn = crewBtnRef.current;
      const drawer = crewDrawerRef.current;
      if (!btn || !drawer) return;
      const bRect = btn.getBoundingClientRect();
      const dRect = drawer.getBoundingClientRect();
      setCrewGenieDy(Math.round(bRect.top + bRect.height * 0.5 - (dRect.top + 28)));
    } else if (renderedFlyout === "music") {
      const btn = musicBtnRef.current;
      const drawer = musicDrawerRef.current;
      if (!btn || !drawer) return;
      const bRect = btn.getBoundingClientRect();
      const dRect = drawer.getBoundingClientRect();
      setMusicGenieDy(Math.round(bRect.top + bRect.height * 0.5 - (dRect.top + 28)));
    }
  }, [renderedFlyout, flyoutPhase]);

  const [syncClient, setSyncClient] = useState<OrbitSyncClient | null>(null);
  const voiceRef = useRef<OrbitVoiceEngine | null>(null);
  const musicRef = useRef<OrbitMusicEngine | null>(null);

  const isSnapshotReadOnly =
    planet.published?.mode === "snapshot" && !isPlanetHost(planet);

  useEffect(() => {
    setPlanet(initialPlanet);
    setTitleDraft(initialPlanet.title);
  }, [initialPlanet]);

  useEffect(() => {
    const onResize = (): void => setIsMobile(window.innerWidth <= 860);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_PREF_KEY, JSON.stringify(layout));
    } catch {
      // ignore
    }
  }, [layout]);

  // Close flyouts on outside click or Escape
  useEffect(() => {
    if (!renderedFlyout) return;
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target as Node;
      if (topbarRef.current?.contains(target)) return;
      if (railRef.current?.contains(target)) return;
      if (crewDrawerRef.current?.contains(target)) return;
      if (musicDrawerRef.current?.contains(target)) return;
      closeRailFlyout();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        closeRailFlyout();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [renderedFlyout, closeRailFlyout]);

  // Boot Yjs + Sync + Voice + Music
  useEffect(() => {
    const ident = getLocalIdentity();
    const sync = new OrbitSyncClient(planet.slug, ident.sessionId, ident.callsign);
    const voiceEng = new OrbitVoiceEngine(sync);
    const musicEng = new OrbitMusicEngine(sync);

    setKickedState({ kicked: false, by: "" });
    setCaptainPeerId(null);
    setCrewPermissions({});

    setSyncClient(sync);
    voiceRef.current = voiceEng;
    musicRef.current = musicEng;

    const unsubConn = sync.subscribeConnection((m) => setConnMode(m));
    const unsubPeers = sync.subscribePeers((list) => setPeers(list));
    const unsubVoice = voiceEng.subscribe((vs) => setVoice(vs));
    const unsubSpeak = voiceEng.onSpeakingChange((sp) => musicEng.setVoiceDucking(sp));
    const unsubMusic = musicEng.subscribe((ms) => setMusic(ms));
    const detachTracker = attachRoomActivityTracker(sync.ydoc);
    const unsubCtrl = sync.subscribeControl((type, payload) => {
      if (type === "room-revoke") {
        setBannerNote("Invite link was regenerated by the Host.");
      } else if (type === "crew-kick") {
        const p = payload as { targetPeerId?: string; by?: string } | null;
        if (p?.targetPeerId === ident.sessionId) {
          voiceEng.leaveVoice();
          setKickedState({ kicked: true, by: p.by || "Captain" });
          sync.destroy();
        }
      } else if (type === "crew-mute") {
        const p = payload as { targetPeerId?: string; muted?: boolean } | null;
        if (p?.targetPeerId === ident.sessionId) {
          voiceEng.setForceMuted(Boolean(p.muted));
        }
      }
    });

    return () => {
      unsubConn();
      unsubPeers();
      unsubVoice();
      unsubSpeak();
      unsubMusic();
      unsubCtrl();
      detachTracker();
      musicEng.destroy();
      voiceEng.destroy();
      sync.destroy();
      setSyncClient(null);
      voiceRef.current = null;
      musicRef.current = null;
    };
  }, [planet.slug]);

  // Sync Yjs Crew Governance & Captain Moderation Maps
  useEffect(() => {
    if (!syncClient) return;
    const govMap = syncClient.ydoc.getMap<unknown>("roomGovernance");
    const permMap = syncClient.ydoc.getMap<CrewPermission>("crewPermissions");
    const kickMap = syncClient.ydoc.getMap<{ kickedAt: number; callsign: string; by: string }>(
      "kickedPeers"
    );

    const metaMap = syncClient.ydoc.getMap<unknown>("meta");
    const syncTitleFromMeta = (): void => {
      const remoteTitle = metaMap.get("planetTitle");
      if (typeof remoteTitle === "string" && remoteTitle.trim() && remoteTitle !== planet.title) {
        setTitleDraft(remoteTitle);
        setPlanet((prev) => (prev.title === remoteTitle ? prev : upsertPlanet({ ...prev, title: remoteTitle })));
      }
    };
    syncTitleFromMeta();
    metaMap.observe(syncTitleFromMeta);

    const syncGov = (): void => {
      const cap = govMap.get("captainPeerId");
      setCaptainPeerId(typeof cap === "string" && cap ? cap : null);
    };

    const syncPerms = (): void => {
      const next: Record<string, CrewPermission> = {};
      permMap.forEach((val, key) => {
        if (val && typeof val === "object") next[key] = val;
      });
      setCrewPermissions(next);
    };

    const syncKick = (): void => {
      const cap = govMap.get("captainPeerId");
      if (cap === syncClient.localPeerId) return;
      const entry = kickMap.get(syncClient.localPeerId);
      if (entry) {
        voiceRef.current?.leaveVoice();
        setKickedState({ kicked: true, by: entry.by || "Captain" });
        syncClient.destroy();
      }
    };

    syncGov();
    syncPerms();
    syncKick();

    govMap.observe(syncGov);
    permMap.observe(syncPerms);
    kickMap.observe(syncKick);

    const claimAsCaptain = (): void => {
      const ident = getLocalIdentity();
      syncClient.ydoc.transact(() => {
        if (!govMap.get("captainPeerId")) {
          govMap.set("captainPeerId", syncClient.localPeerId);
          govMap.set("captainCallsign", ident.callsign);
        }
      });
    };

    let settleTimer = 0;
    if (isPlanetHost(planet) && !govMap.get("captainPeerId")) {
      claimAsCaptain();
    } else if (!govMap.get("captainPeerId")) {
      settleTimer = window.setTimeout(() => {
        if (!govMap.get("captainPeerId") && syncClient.peers.length <= 1) {
          claimAsCaptain();
        }
      }, 1200);
    }

    return () => {
      window.clearTimeout(settleTimer);
      metaMap.unobserve(syncTitleFromMeta);
      govMap.unobserve(syncGov);
      permMap.unobserve(syncPerms);
      kickMap.unobserve(syncKick);
    };
  }, [syncClient, planet.slug, planet.hostSecret]);

  const isCaptain = Boolean(syncClient && captainPeerId === syncClient.localPeerId);
  const myPerms: CrewPermission =
    !isCaptain && syncClient ? crewPermissions[syncClient.localPeerId] || {} : {};
  const effectiveDocReadOnly =
    isSnapshotReadOnly || Boolean(myPerms.docRestricted || myPerms.viewOnly);
  const effectiveBoardReadOnly =
    isSnapshotReadOnly || Boolean(myPerms.boardRestricted || myPerms.viewOnly);

  useEffect(() => {
    voiceRef.current?.setForceMuted(Boolean(myPerms.mutedByCaptain));
  }, [myPerms.mutedByCaptain, syncClient]);

  // Keyboard shortcut: `M` to mute/unmute mic outside inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== "m" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (voiceRef.current?.currentState.joined && !voiceRef.current.currentState.forceMuted) {
        e.preventDefault();
        voiceRef.current.toggleMute();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    return subscribeTheme(setTheme);
  }, []);

  const toggleRailCollapsed = useCallback((next?: boolean) => {
    setRailCollapsed((prev) => {
      const val = typeof next === "boolean" ? next : !prev;
      try {
        localStorage.setItem(RAIL_COLLAPSED_KEY, val ? "1" : "0");
      } catch {
        // ignore
      }
      if (val) {
        closeRailFlyout();
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && railRef.current?.contains(activeEl)) {
          activeEl.blur();
        }
        window.requestAnimationFrame(() => railReopenRef.current?.focus());
      }
      return val;
    });
  }, []);

  useEffect(() => {
    const el = railRef.current as (HTMLElement & { inert: boolean }) | null;
    if (el) el.inert = railCollapsed;
  }, [railCollapsed]);

  useEffect(() => {
    const onRailShortcut = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
        e.preventDefault();
        toggleRailCollapsed();
      }
    };
    window.addEventListener("keydown", onRailShortcut);
    return () => window.removeEventListener("keydown", onRailShortcut);
  }, [toggleRailCollapsed]);

  const handleCallsignChange = useCallback(
    (next: string) => {
      const updated = updateLocalCallsign(next);
      setCallsign(updated.callsign);
      syncClient?.updatePresence({ callsign: updated.callsign });
    },
    [syncClient]
  );

  const visiblePanels = visiblePanelsForPreset(layout.preset, layout.order);

  const setPreset = (preset: LayoutPreset): void => {
    setLayout((prev) => ({ ...prev, preset }));
  };

  const toggleCommsQuick = (): void => {
    setLayout((prev) => ({
      ...prev,
      preset: prev.preset === "command" ? "split" : "command",
    }));
  };

  const swapPanels = (): void => {
    setLayout((prev) => {
      const nonChat = prev.order.filter((p) => p !== "chat");
      const swapped = [nonChat[1], nonChat[0], "chat"] as PanelId[];
      return { ...prev, order: swapped };
    });
  };

  const getPanelWeight = (panelId: PanelId): number => {
    if (layout.preset === "focus") return 100;
    if (layout.preset === "split") {
      return panelId === "doc" ? layout.splitWeights.doc : layout.splitWeights.board;
    }
    return layout.commandWeights[panelId];
  };

  const startResize = (leftPanel: PanelId, rightPanel: PanelId, startX: number): void => {
    const bodyWidth = bodyRef.current?.clientWidth || window.innerWidth;
    const initLeft = getPanelWeight(leftPanel);
    const initRight = getPanelWeight(rightPanel);
    const total = initLeft + initRight;

    const onMove = (ev: PointerEvent): void => {
      const deltaPct = ((ev.clientX - startX) / Math.max(300, bodyWidth)) * 100;
      const nextLeft = Math.max(16, Math.min(total - 16, initLeft + deltaPct));
      const nextRight = total - nextLeft;
      setLayout((prev) => {
        if (prev.preset === "split") {
          return {
            ...prev,
            splitWeights: {
              ...prev.splitWeights,
              [leftPanel]: nextLeft,
              [rightPanel]: nextRight,
            },
          };
        }
        return {
          ...prev,
          commandWeights: {
            ...prev.commandWeights,
            [leftPanel]: nextLeft,
            [rightPanel]: nextRight,
          },
        };
      });
    };

    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const [aboutDraft, setAboutDraft] = useState(initialPlanet.description || "");
  useEffect(() => {
    setAboutDraft(planet.description || "");
  }, [planet.slug, planet.description]);

  // Keep ephemeral local activity timestamp fresh while this workspace tab is open
  useEffect(() => {
    touchPlanetActivity(planet.slug);
    const id = window.setInterval(() => touchPlanetActivity(planet.slug), 30_000);
    const onLeave = () => touchPlanetActivity(planet.slug);
    window.addEventListener("beforeunload", onLeave);
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("beforeunload", onLeave);
      window.removeEventListener("pagehide", onLeave);
      touchPlanetActivity(planet.slug);
    };
  }, [planet.slug]);

  const updatePlanetCategory = (nextCat: PlanetCategory): void => {
    if (!isCaptain) return;
    if (syncClient) {
      syncClient.ydoc.getMap("meta").set("planetCategory", nextCat);
    }
    const next = upsertPlanet({ ...planet, category: nextCat });
    setPlanet(next);
  };

  const commitPlanetAbout = (): void => {
    if (!isCaptain) return;
    const clean = aboutDraft.trim().slice(0, 320);
    if (syncClient) {
      syncClient.ydoc.getMap("meta").set("planetDescription", clean);
    }
    const next = upsertPlanet({
      ...planet,
      description: clean || "Collaborative Orbit Planet with shared docs, whiteboard, chat, voice, and music.",
      published: planet.published
        ? { ...planet.published, summary: clean || planet.published.summary }
        : undefined,
    });
    setPlanet(next);
  };

  const livePlanetTitle = titleDraft.trim() || planet.title;

  const commitTitle = (): void => {
    const clean = titleDraft.trim() || planet.title;
    setTitleDraft(clean);
    if (syncClient) {
      syncClient.ydoc.getMap("meta").set("planetTitle", clean);
    }
    if (clean !== planet.title) {
      setPlanet(upsertPlanet({ ...planet, title: clean }));
    }
  };

  const handleForkSnapshot = (): void => {
    const forked = createPlanet({
      title: `${planet.title} (Fork)`,
      category: planet.category,
      ownerHandle: signedInUser,
      starter: planet.starter,
    });
    onSwitchPlanet(forked.slug);
  };

  const handleImportOrbit = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportingBusy(true);
    try {
      const snap = await parseOrbitSnapshotFile(file);
      const updated = upsertPlanet({ ...planet, title: snap.planet.title });
      setPlanet(updated);
      setTitleDraft(updated.title);
      if (snap.docHtml) docRef.current?.loadHtmlContent(snap.docHtml);
      else if (snap.docMarkdown) docRef.current?.loadMarkdownContent(snap.docMarkdown);
      if (snap.boardElements.length) boardRef.current?.loadElements(snap.boardElements);
      setBannerNote(`Restored snapshot "${snap.planet.title}".`, "cobalt");
    } catch {
      setBannerNote("Could not parse .orbit backup file.");
    } finally {
      setImportingBusy(false);
    }
  };

  const handleImportDocx = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportingBusy(true);
    setBannerNote(`Converting "${file.name}" into Document...`);
    try {
      const { importDocxToHtml } = await import("./file-importers.ts");
      const { html } = await importDocxToHtml(file);
      docRef.current?.loadHtmlContent(html);
      setBannerNote(`Imported Word document "${file.name}".`, "cobalt");
    } catch {
      setBannerNote(`Failed to convert Word file "${file.name}".`);
    } finally {
      setImportingBusy(false);
    }
  };

  const handleImportPdf = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportingBusy(true);
    setBannerNote(`Converting PDF "${file.name}" into editable Document...`);
    try {
      const { importPdfToHtml } = await import("./file-importers.ts");
      const { html } = await importPdfToHtml(file);
      docRef.current?.loadHtmlContent(html);
      setBannerNote(`Converted PDF "${file.name}" to editable Document.`, "cobalt");
    } catch {
      setBannerNote(`Could not extract text from PDF "${file.name}".`);
    } finally {
      setImportingBusy(false);
    }
  };

  const handleImportExcalidraw = async (
    e: React.ChangeEvent<HTMLInputElement>
  ): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImportingBusy(true);
    try {
      const { importExcalidrawFile } = await import("./file-importers.ts");
      const { elements } = await importExcalidrawFile(file);
      boardRef.current?.loadElements(elements);
      setBannerNote(`Loaded ${elements.length} objects from "${file.name}" onto Spatial Board.`, "cobalt");
    } catch {
      setBannerNote(`Could not parse Excalidraw file "${file.name}".`);
    } finally {
      setImportingBusy(false);
    }
  };

  const modeBadgeLabel =
    planet.visibility === "public"
      ? "PUBLIC · EXPLORE"
      : planet.lifecycle === "persistent"
        ? "PERSISTENT · PRIVATE"
        : "EPHEMERAL · LOCAL + P2P";

  const switchPlanetVisibility = (nextVis: "private" | "public"): void => {
    if (nextVis === "private") {
      const updated = upsertPlanet({
        ...planet,
        visibility: "private",
        published: undefined,
      });
      setPlanet(updated);
      closeRailFlyout();
      setBannerNote("Planet switched to Private (hidden from Explore).");
      return;
    }

    const badges = ["DOC", "BOARD"];
    if (music?.playing) badges.push("AUDIO");
    const updated = upsertPlanet({
      ...planet,
      visibility: "public",
      ownerHandle: signedInUser || planet.ownerHandle,
      published: planet.published || {
        mode: "live",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: Date.now(),
        summary: planet.description,
        badges,
      },
    });
    setPlanet(updated);
    closeRailFlyout();
    setBannerNote("Planet is now Public and discoverable on Explore.");
  };

  const handleToggleCrewMute = (targetPeerId: string): void => {
    if (!isCaptain || !syncClient) return;
    const permMap = syncClient.ydoc.getMap<CrewPermission>("crewPermissions");
    const cur = permMap.get(targetPeerId) || {};
    const nextMuted = !cur.mutedByCaptain;
    permMap.set(targetPeerId, { ...cur, mutedByCaptain: nextMuted });
    syncClient.broadcastRoomControl("crew-mute", { targetPeerId, muted: nextMuted });
  };

  const handleToggleDocRestrict = (targetPeerId: string): void => {
    if (!isCaptain || !syncClient) return;
    const permMap = syncClient.ydoc.getMap<CrewPermission>("crewPermissions");
    const cur = permMap.get(targetPeerId) || {};
    const nextDoc = !cur.docRestricted;
    permMap.set(targetPeerId, {
      ...cur,
      docRestricted: nextDoc,
      viewOnly: nextDoc && Boolean(cur.boardRestricted),
    });
  };

  const handleToggleBoardRestrict = (targetPeerId: string): void => {
    if (!isCaptain || !syncClient) return;
    const permMap = syncClient.ydoc.getMap<CrewPermission>("crewPermissions");
    const cur = permMap.get(targetPeerId) || {};
    const nextBoard = !cur.boardRestricted;
    permMap.set(targetPeerId, {
      ...cur,
      boardRestricted: nextBoard,
      viewOnly: Boolean(cur.docRestricted) && nextBoard,
    });
  };

  const handleToggleViewOnly = (targetPeerId: string): void => {
    if (!isCaptain || !syncClient) return;
    const permMap = syncClient.ydoc.getMap<CrewPermission>("crewPermissions");
    const cur = permMap.get(targetPeerId) || {};
    const nextView = !cur.viewOnly;
    permMap.set(targetPeerId, {
      ...cur,
      viewOnly: nextView,
      docRestricted: nextView,
      boardRestricted: nextView,
    });
  };

  const handleKickPeer = (targetPeerId: string, targetCallsign: string): void => {
    if (!isCaptain || !syncClient) return;
    const kickMap = syncClient.ydoc.getMap<{ kickedAt: number; callsign: string; by: string }>(
      "kickedPeers"
    );
    kickMap.set(targetPeerId, {
      kickedAt: Date.now(),
      callsign: targetCallsign,
      by: callsign,
    });
    syncClient.broadcastRoomControl("crew-kick", { targetPeerId, by: callsign });
    syncClient.evictPeer(targetPeerId);
    setBannerNote(`Removed ${targetCallsign} from this Planet.`);
  };

  const restrictionBanner = !isCaptain
    ? myPerms.viewOnly
      ? "VIEW MODE · Captain restricted your Document & Drawing access"
      : myPerms.docRestricted && myPerms.boardRestricted
        ? "RESTRICTED · Captain disabled Document & Drawing editing for you"
        : myPerms.docRestricted
          ? "DOC RESTRICTED · Captain disabled Document editing for you"
          : myPerms.boardRestricted
            ? "BOARD RESTRICTED · Captain disabled Drawing Board for you"
            : myPerms.mutedByCaptain
              ? "MIC MUTED · Captain muted your microphone"
              : ""
    : "";

  const anySpeaking = Boolean(voice?.speaking || peers.some((p) => p.speaking));
  const edgeGlowActive = docAiBusy || boardAiBusy || chatAiBusy || importingBusy;

  const handleDrawElementsOnBoard = useCallback(
    (elements: unknown[]) => {
      if (boardRef.current) {
        boardRef.current.appendElements(elements, true);
        return;
      }
      if (!syncClient) return;
      const boardMap = syncClient.ydoc.getMap("board");
      const prev = Array.isArray(boardMap.get("elements"))
        ? [...(boardMap.get("elements") as unknown[])]
        : [];
      syncClient.ydoc.transact(() => {
        boardMap.set("elements", [...prev, ...elements]);
      });
    },
    [syncClient]
  );

  const handleFocusBoard = useCallback(() => {
    if (isMobile) {
      setMobileTab("board");
      return;
    }
    if (layout.preset === "focus") {
      setLayout((prev) => ({ ...prev, preset: "command" }));
    }
  }, [isMobile, layout.preset]);

  const sharedMusicProps = {
    music,
    anySpeaking,
    onTogglePlay: () => musicRef.current?.togglePlayPause(),
    onSkipNext: () => musicRef.current?.skipNext(),
    onSkipPrev: () => musicRef.current?.skipPrev(),
    onSeek: (sec: number) => musicRef.current?.seek(sec),
    onSetVolume: (v: number) => musicRef.current?.setLocalVolume(v),
    onToggleMute: () => musicRef.current?.toggleLocalMute(),
    onToggleAutoDuck: () => musicRef.current?.toggleAutoDuck(),
    onSyncAudio: () => musicRef.current?.syncAudioClick(),
    onPlayTrack: (t: Parameters<OrbitMusicEngine["playTrack"]>[0]) => musicRef.current?.playTrack(t),
    onSearchCatalog: (q: string) => void musicRef.current?.fetchAudiusCatalog(q),
    onSelectGenre: (g: string) => void musicRef.current?.fetchAudiusCatalog("", g),
    onAddToQueue: (t: Parameters<OrbitMusicEngine["addToQueue"]>[0]) => musicRef.current?.addToQueue(t),
    onRemoveFromQueue: (idx: number) => musicRef.current?.removeFromQueue(idx),
    onClearQueue: () => musicRef.current?.clearQueue(),
    onCreatePlaylist: (name: string) => {
      const pl = musicRef.current?.createPlaylist(name);
      if (pl) setBannerNote(`Created playlist "${pl.name}".`, "cobalt");
    },
    onDeletePlaylist: (id: string) => musicRef.current?.deletePlaylist(id),
    onAddTrackToPlaylist: (plId: string, t: Parameters<OrbitMusicEngine["addTrackToPlaylist"]>[1]) => {
      musicRef.current?.addTrackToPlaylist(plId, t);
      setBannerNote(`Added "${t.title}" to playlist.`, "cobalt");
    },
    onRemoveTrackFromPlaylist: (plId: string, trackId: string) =>
      musicRef.current?.removeTrackFromPlaylist(plId, trackId),
    onLoadPlaylistTracks: (plId: string) =>
      musicRef.current ? musicRef.current.loadAudiusPlaylistTracks(plId) : Promise.resolve([]),
    onPlayPlaylist: (plId: string) => void musicRef.current?.playPlaylist(plId),
  };

  const renderDocPanel = () =>
    syncClient ? (
      <DocPanel
        ydoc={syncClient.ydoc}
        planet={planet}
        liveTitle={livePlanetTitle}
        exportRef={docRef}
        connectionMode={connMode}
        readOnly={effectiveDocReadOnly}
        callsign={callsign}
        getBoardElements={() => boardRef.current?.getElements() || []}
        onAiStreamingChange={setDocAiBusy}
      />
    ) : null;

  const renderBoardPanel = () =>
    syncClient ? (
      <Suspense
        fallback={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              height: "100%",
              color: "var(--ws-muted, #8b8b96)",
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: "12px",
              letterSpacing: "0.06em",
            }}
          >
            Loading Spatial Board…
          </div>
        }
      >
        <LazyBoardPanel
          ydoc={syncClient.ydoc}
          planet={planet}
          liveTitle={livePlanetTitle}
          exportRef={boardRef}
          getDocContext={() => docRef.current?.getText() || ""}
          onAiStreamingChange={setBoardAiBusy}
          onBanner={setBannerNote}
          readOnly={effectiveBoardReadOnly}
          theme={theme}
        />
      </Suspense>
    ) : null;

  const renderChatPanel = (collapsed: boolean) =>
    syncClient ? (
      <ChatPanel
        ydoc={syncClient.ydoc}
        whenSynced={syncClient.persistence.whenSynced}
        planetTitle={livePlanetTitle}
        callsign={callsign}
        onCallsignChange={handleCallsignChange}
        collapsed={collapsed}
        onUnreadChange={setUnreadChat}
        voice={voice}
        peers={peers}
        onJoinVoice={() => void voiceRef.current?.joinVoice()}
        onToggleMute={() => voiceRef.current?.toggleMute()}
        onLeaveVoice={() => voiceRef.current?.leaveVoice()}
        onUnlockVoiceAudio={() => void voiceRef.current?.unlockRemoteAudio()}
        getDocContext={() => docRef.current?.getText() || ""}
        getBoardContext={() => boardRef.current?.getElements() || []}
        onInsertAiIntoDoc={(txt) => docRef.current?.insertTextAtEnd(txt)}
        onDrawOnBoard={handleDrawElementsOnBoard}
        onFocusBoard={handleFocusBoard}
        onAiStreamingChange={setChatAiBusy}
        docReadOnly={effectiveDocReadOnly}
        boardReadOnly={effectiveBoardReadOnly}
        readOnly={isSnapshotReadOnly}
      />
    ) : null;

  return (
    <div className="ws-shell">
      <div className={`ws-edge-glow ${edgeGlowActive ? "is-active" : ""}`} aria-hidden="true" />
      <StackingBanners banners={banners} onDismiss={dismissBanner} />
      {kickedState.kicked && (
        <div className="ws-kicked-overlay" role="alertdialog" aria-modal="true" aria-label="Removed from Planet">
          <div className="ws-kicked-card">
            <OrbitIcon size={24} />
            <h2>Removed from Planet</h2>
            <p>
              You were removed from <strong>{planet.title}</strong> by the Captain ({kickedState.by}).
            </p>
            <button type="button" className="ws-btn-primary" onClick={onExitHome}>
              Return to Orbit
            </button>
          </div>
        </div>
      )}

      {/* Streamlined 52px Single Top Header */}
      <header className="ws-topbar" ref={topbarRef}>
        <div className="ws-top-left">
          <button
            type="button"
            className="ws-brand-btn"
            onClick={onExitHome}
            title="Return to Orbit home"
          >
            <OrbitIcon size={17} />
            <span>ORBIT</span>
          </button>

          <label className="ws-planet-title-wrap">
            <span className="ws-planet-title-prefix">Planet :</span>
            <input
              type="text"
              className="ws-title-input"
              value={titleDraft}
              maxLength={48}
              readOnly={isSnapshotReadOnly}
              aria-label="Planet name"
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </label>
        </div>

        {/* Center: Focus / Split / Command / Animated Elongated Custom Pill + Swap */}
        <div className="ws-top-center ws-desktop-only">
          <div className="ws-seg" role="group" aria-label="Workspace layout presets">
            <button
              type="button"
              className={`ws-seg-item ${layout.preset === "focus" ? "is-active" : ""}`}
              onClick={() => setPreset("focus")}
            >
              Focus
            </button>
            <button
              type="button"
              className={`ws-seg-item ${layout.preset === "split" ? "is-active" : ""}`}
              onClick={() => setPreset("split")}
            >
              Split
            </button>
            <button
              type="button"
              className={`ws-seg-item ${layout.preset === "command" ? "is-active" : ""}`}
              onClick={() => setPreset("command")}
            >
              Command
            </button>
            <div className={`ws-custom-pill-wrap ${layout.preset === "custom" ? "is-expanded" : ""}`}>
              <button
                type="button"
                className={`ws-seg-item ${layout.preset === "custom" ? "is-active" : ""}`}
                onClick={() => setPreset("custom")}
                aria-expanded={layout.preset === "custom"}
              >
                Custom
              </button>
              <div className="ws-custom-pill-drawer" aria-hidden={layout.preset !== "custom"}>
                <div className="ws-custom-pill-inner">
                  {CUSTOM_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      tabIndex={layout.preset === "custom" ? 0 : -1}
                      className={`ws-custom-preset-btn ${customPreset === p.id ? "is-selected" : ""}`}
                      title={p.title}
                      onClick={() => {
                        setCustomPreset(p.id);
                        setCustomPresetNonce((n) => n + 1);
                        try {
                          localStorage.setItem("orbit_ws_custom_preset_v1", p.id);
                        } catch {
                          // ignore
                        }
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {layout.preset !== "custom" && (
            <button
              type="button"
              className="ws-header-icon-btn ws-btn-swap"
              onClick={swapPanels}
              title="Swap Document and Spatial Board sides"
              aria-label="Swap workspace panels"
            >
              <SwapIcon />
            </button>
          )}
        </div>

        {/* Top-Right Corner: Theme Toggle + Chat Toggle */}
        <div className="ws-top-right">
          <button
            type="button"
            className="ws-header-icon-btn ws-btn-theme"
            onClick={() => toggleTheme()}
            title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            aria-pressed={theme === "light"}
          >
            <IconSwap swapKey={theme}>
              {theme === "light" ? <MoonIcon size={14} /> : <SunIcon size={14} />}
            </IconSwap>
          </button>

          <button
            type="button"
            className={`ws-top-btn ws-btn-chat ws-desktop-only ${layout.preset === "command" ? "is-util-active" : ""}`}
            onClick={toggleCommsQuick}
            title={layout.preset === "command" ? "Hide Room Chat & Audio" : "Show Room Chat & Audio"}
            aria-label="Toggle Room Chat and Audio panel"
            aria-pressed={layout.preset === "command"}
          >
            {layout.preset === "command" && <span className="ws-active-dot" aria-hidden="true" />}
            <ChatIcon size={14} />
            <span>Chat</span>
            {layout.preset !== "command" && unreadChat > 0 && (
              <span key={unreadChat} className="ws-top-unread-badge ws-diag-badge-pop">
                {unreadChat}
              </span>
            )}
          </button>
        </div>
      </header>

      {isSnapshotReadOnly && (
        <div className="ws-banner">
          <span>PUBLISHED READ-ONLY SNAPSHOT · VIEWING {planet.title.toUpperCase()}</span>
          <button type="button" className="ws-btn-primary ws-btn-xs" onClick={handleForkSnapshot}>
            Fork to Editable Planet →
          </button>
        </div>
      )}

      {!isSnapshotReadOnly && restrictionBanner && (
        <div className="ws-banner is-restricted-banner">
          <span>{restrictionBanner}</span>
        </div>
      )}

      {/* Main Row: Left Vertical Control Bar + Split Panes */}
      <div className="ws-workspace-main">
        {/* Left Vertical Control Bar (Collapsible) */}
        <aside
          className={`ws-left-rail ${railCollapsed ? "is-collapsed" : ""}`}
          ref={railRef}
          aria-label="Workspace actions"
        >
          <div className="ws-rail-group">
            <button
              type="button"
              className="ws-rail-btn ws-rail-hub"
              onClick={onOpenDashboard}
              title="Dashboard & Create Planet Hub"
              aria-label="Dashboard & Create Planet Hub"
            >
              <DashboardIcon size={16} />
              <span className="ws-rail-lbl">Hub</span>
            </button>

            <div className="ws-rail-anchor">
              <button
                type="button"
                className={`ws-rail-btn ws-rail-vis ${
                  planet.visibility === "public" ? "is-cobalt" : "is-private-mode"
                } ${railFlyout === "visibility" ? "is-active" : ""} ${
                  genieBounceBtn === "visibility" ? "is-genie-dock-bounce" : ""
                }`}
                onClick={() => toggleRailFlyout("visibility")}
                title={
                  planet.visibility === "public"
                    ? "Public Planet · Click to switch to Private or configure"
                    : "Private Planet · Click to toggle Public / Private"
                }
                aria-label="Toggle Private or Public Planet"
                aria-expanded={railFlyout === "visibility"}
              >
                <IconSwap swapKey={planet.visibility}>
                  {planet.visibility === "public" ? <PublishIcon size={16} /> : <LockIcon size={16} />}
                </IconSwap>
                <span className="ws-rail-lbl">
                  <TextMorph text={planet.visibility === "public" ? "Public" : "Private"} />
                </span>
              </button>

              {renderedFlyout === "visibility" && (
                <div
                  className={`ws-rail-flyout ws-vis-flyout ws-genie-rail-top is-genie-${flyoutPhase}`}
                  role="menu"
                  aria-label="Planet visibility"
                >
                  <div className="ws-pop-section-lbl">PLANET VISIBILITY</div>
                  <button
                    type="button"
                    className={`ws-vis-option ${planet.visibility !== "public" ? "is-selected-private" : ""}`}
                    onClick={() => switchPlanetVisibility("private")}
                  >
                    <span className="ws-vis-opt-head">
                      <LockIcon size={13} />
                      <span>Private Planet</span>
                    </span>
                    <span className="ws-vis-opt-sub">
                      Invite-only · Works without sign-in · Hidden from Explore
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`ws-vis-option ${planet.visibility === "public" ? "is-selected-public" : ""}`}
                    onClick={() => switchPlanetVisibility("public")}
                  >
                    <span className="ws-vis-opt-head">
                      <PublishIcon size={13} />
                      <span>Public Planet</span>
                    </span>
                    <span className="ws-vis-opt-sub">
                      Listed live on Explore · Anyone can discover &amp; collaborate
                    </span>
                  </button>

                  <div className="ws-menu-divider" />
                  <div className="ws-pop-section-lbl">CATEGORY</div>
                  <div className="ws-vis-cat-grid" role="group" aria-label="Planet category">
                    {(
                      [
                        ["engineering", "Engineering"],
                        ["design", "Design & Art"],
                        ["study", "Study"],
                        ["music", "Music"],
                      ] as Array<[PlanetCategory, string]>
                    ).map(([catId, label]) => (
                      <button
                        key={catId}
                        type="button"
                        disabled={!isCaptain}
                        className={`ws-vis-cat-pill ${planet.category === catId ? "is-active" : ""}`}
                        onClick={() => updatePlanetCategory(catId)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="ws-pop-section-lbl" style={{ marginTop: "8px" }}>
                    ABOUT THIS PLANET
                  </div>
                  <textarea
                    className="ws-vis-about-input"
                    rows={3}
                    maxLength={320}
                    disabled={!isCaptain}
                    placeholder="Describe what this Planet is about..."
                    value={aboutDraft}
                    onChange={(e) => setAboutDraft(e.target.value)}
                    onBlur={commitPlanetAbout}
                  />

                  <div className="ws-menu-divider" />
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      setModal("publish");
                    }}
                  >
                    <span>Selective publish settings...</span>
                  </button>
                </div>
              )}
            </div>

            <button
              ref={crewBtnRef}
              type="button"
              className={`ws-rail-btn ws-rail-crew ${railFlyout === "crew" ? "is-active" : ""} ${
                genieBounceBtn === "crew" ? "is-genie-dock-bounce" : ""
              }`}
              onClick={() => toggleRailFlyout("crew")}
              title="View Crew & Captain permissions"
              aria-label="Crew participants"
              aria-expanded={railFlyout === "crew"}
            >
              <span className="ws-rail-icon-status">
                <CrewIcon size={16} />
                <span key={peers.length} className="ws-rail-count-badge ws-diag-badge-pop">
                  {peers.length}
                </span>
              </span>
              <span className="ws-rail-lbl">Crew</span>
            </button>

            <button
              ref={musicBtnRef}
              type="button"
              className={`ws-rail-btn ws-rail-music ${railFlyout === "music" ? "is-active" : ""} ${
                music?.playing ? "is-music-playing" : ""
              } ${genieBounceBtn === "music" ? "is-genie-dock-bounce" : ""}`}
              onClick={() => toggleRailFlyout("music")}
              title={
                music?.playing && music.currentTrack
                  ? `Playing: ${music.currentTrack.title} · Click to open Music Studio`
                  : "Audius Music, Search & Playlists"
              }
              aria-label="Room Music and Playlists"
              aria-expanded={railFlyout === "music"}
            >
              <span className="ws-rail-icon-status">
                <MusicIcon size={16} />
                {music?.playing && (
                  <span className="ws-rail-eq-mini" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </span>
              <span className="ws-rail-lbl">Music</span>
            </button>

            <button
              type="button"
              className="ws-rail-btn ws-rail-share"
              onClick={() => {
                closeRailFlyout();
                setModal("share");
              }}
              title="Share invite link, QR & passcode"
              aria-label="Share Planet"
            >
              <ShareIcon size={16} />
              <span className="ws-rail-lbl">Share</span>
            </button>

            <div className="ws-rail-anchor">
              <button
                type="button"
                className={`ws-rail-btn ws-rail-export ${railFlyout === "export" ? "is-active" : ""} ${
                  genieBounceBtn === "export" ? "is-genie-dock-bounce" : ""
                }`}
                onClick={() => toggleRailFlyout("export")}
                title="Export Document, Board, Chat, or .orbit Archive"
                aria-label="Export options"
                aria-expanded={railFlyout === "export"}
              >
                <ExportIcon size={16} />
                <span className="ws-rail-lbl">Export</span>
              </button>

              {renderedFlyout === "export" && (
                <div
                  className={`ws-rail-flyout ws-genie-rail-top is-genie-${flyoutPhase}`}
                  role="menu"
                  aria-label="Export formats"
                >
                  <div className="ws-pop-section-lbl">EXPORT DOCUMENT</div>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      downloadBlob(`${planet.slug}.md`, docRef.current?.getMarkdown() || "", "text/markdown");
                    }}
                  >
                    Markdown (.md)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      const html = buildStandaloneHtml(planet.title, docRef.current?.getHtml() || "<p></p>");
                      downloadBlob(`${planet.slug}.html`, html, "text/html");
                    }}
                  >
                    HTML Page (.html)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      downloadBlob(`${planet.slug}.txt`, docRef.current?.getText() || "", "text/plain");
                    }}
                  >
                    Plain Text (.txt)
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      closeRailFlyout();
                      const blob = await buildDocxBlob(
                        planet.title,
                        docRef.current?.getHtml() || "<p></p>"
                      );
                      downloadBlob(
                        `${planet.slug}.docx`,
                        blob,
                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                      );
                    }}
                  >
                    Word Document (.docx)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      docRef.current?.printPdf();
                    }}
                  >
                    Print / Save PDF (.pdf)
                  </button>

                  <div className="ws-menu-divider" />
                  <div className="ws-pop-section-lbl">BOARD &amp; ROOM</div>
                  <button
                    type="button"
                    onClick={async () => {
                      closeRailFlyout();
                      const svg = await boardRef.current?.exportSvg();
                      if (svg) downloadBlob(`${planet.slug}-board.svg`, svg, "image/svg+xml");
                    }}
                  >
                    Spatial Board (.svg)
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      closeRailFlyout();
                      const png = await boardRef.current?.exportPng();
                      if (png) downloadBlob(`${planet.slug}-board.png`, png, "image/png");
                    }}
                  >
                    Spatial Board (.png)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      const blob = boardRef.current?.exportExcalidraw();
                      if (blob) downloadBlob(`${planet.slug}.excalidraw`, blob, "application/json");
                    }}
                  >
                    Excalidraw Scene (.excalidraw)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      if (!syncClient) return;
                      const txt = formatChatTranscript(readChatEntries(syncClient.ydoc));
                      downloadBlob(`${planet.slug}-chat.txt`, txt, "text/plain");
                    }}
                  >
                    Chat Transcript (.txt)
                  </button>

                  <div className="ws-menu-divider" />
                  <button
                    type="button"
                    onClick={async () => {
                      closeRailFlyout();
                      if (!syncClient) return;
                      const [svg, png] = await Promise.all([
                        boardRef.current?.exportSvg() || null,
                        boardRef.current?.exportPng() || null,
                      ]);
                      await exportAllZipBundle({
                        slug: planet.slug,
                        docMarkdown: docRef.current?.getMarkdown() || "",
                        docHtml: docRef.current?.getHtml() || "",
                        boardElements: boardRef.current?.getElements() || [],
                        boardSvgBlob: svg,
                        boardPngBlob: png,
                        ydoc: syncClient.ydoc,
                        planet,
                      });
                    }}
                  >
                    Export All Bundle (.zip)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      if (!syncClient) return;
                      const snap = buildOrbitSnapshot(
                        planet,
                        docRef.current?.getHtml() || "",
                        docRef.current?.getMarkdown() || "",
                        boardRef.current?.getElements() || [],
                        syncClient.ydoc,
                        true
                      );
                      downloadBlob(`${planet.slug}.orbit`, JSON.stringify(snap, null, 2), "application/json");
                    }}
                  >
                    Backup Snapshot (.orbit)
                  </button>
                </div>
              )}
            </div>

            <div className="ws-rail-anchor">
              <button
                type="button"
                className={`ws-rail-btn ws-rail-import ${railFlyout === "import" ? "is-active" : ""} ${
                  genieBounceBtn === "import" ? "is-genie-dock-bounce" : ""
                }`}
                onClick={() => toggleRailFlyout("import")}
                title="Import .orbit, Word (.docx), Excalidraw (.excalidraw), or PDF"
                aria-label="Import files"
                aria-expanded={railFlyout === "import"}
              >
                <ImportIcon size={16} />
                <span className="ws-rail-lbl">Import</span>
              </button>

              {renderedFlyout === "import" && (
                <div
                  className={`ws-rail-flyout ws-genie-rail-top is-genie-${flyoutPhase}`}
                  role="menu"
                  aria-label="Import formats"
                >
                  <div className="ws-pop-section-lbl">IMPORT INTO WORKSPACE</div>
                  <button
                    type="button"
                    onClick={() => {
                      closeRailFlyout();
                      orbitImportRef.current?.click();
                    }}
                  >
                    <span>Orbit Snapshot (.orbit)</span>
                    <span className="ws-pop-hint">Full room</span>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveDocReadOnly}
                    onClick={() => {
                      closeRailFlyout();
                      docxImportRef.current?.click();
                    }}
                  >
                    <span>Word Document (.docx)</span>
                    <span className="ws-pop-hint">Doc editor</span>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveBoardReadOnly}
                    onClick={() => {
                      closeRailFlyout();
                      excalImportRef.current?.click();
                    }}
                  >
                    <span>Excalidraw File (.excalidraw)</span>
                    <span className="ws-pop-hint">Board</span>
                  </button>
                  <button
                    type="button"
                    disabled={effectiveDocReadOnly}
                    onClick={() => {
                      closeRailFlyout();
                      pdfImportRef.current?.click();
                    }}
                  >
                    <span>PDF → Editable Doc (.pdf)</span>
                    <span className="ws-pop-hint">Convert</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="ws-rail-group">
            <button
              type="button"
              className="ws-rail-btn ws-rail-save"
              onClick={() => {
                closeRailFlyout();
                setModal("save");
              }}
              title={
                planet.lifecycle === "persistent"
                  ? "Saved to your Orbit Dashboard"
                  : "Save Planet persistently"
              }
              aria-label="Save Planet"
            >
              <SaveIcon size={16} />
              <span className="ws-rail-lbl">Save</span>
            </button>

            <div className="ws-rail-anchor">
              <button
                type="button"
                className={`ws-rail-btn ws-rail-local ${railFlyout === "telemetry" ? "is-active" : ""} ${
                  genieBounceBtn === "telemetry" ? "is-genie-dock-bounce" : ""
                }`}
                onClick={() => toggleRailFlyout("telemetry")}
                title={`${modeBadgeLabel}: inspect storage & privacy`}
                aria-label="Session telemetry and privacy"
                aria-expanded={railFlyout === "telemetry"}
              >
                <span className={`ws-rail-icon-status ${connMode !== "offline" ? "is-verified" : ""}`}>
                  {connMode !== "offline" ? <ShieldCheckIcon size={16} /> : <ShieldIcon size={16} />}
                </span>
                <span className="ws-rail-lbl">
                  {planet.lifecycle === "persistent" ? "Saved" : "Local"}
                </span>
              </button>

              {renderedFlyout === "telemetry" && (
                <div
                  className={`ws-rail-flyout ws-rail-flyout-bottom ws-privacy-popover ws-genie-rail-bottom is-genie-${flyoutPhase}`}
                  role="dialog"
                  aria-label="Privacy Telemetry"
                >
                  <div className="ws-pop-head-row">
                    <span className={`ws-telemetry-pill-inline ${planet.visibility === "public" ? "is-public" : "is-local"}`}>
                      {planet.visibility === "public" ? (
                        <PublishIcon size={13} />
                      ) : planet.lifecycle === "persistent" ? (
                        <LockIcon size={13} />
                      ) : (
                        <ShieldCheckIcon size={13} />
                      )}
                      <span>{modeBadgeLabel}</span>
                    </span>
                    <button
                      type="button"
                      className="ws-icon-btn"
                      onClick={() => closeRailFlyout()}
                      aria-label="Close telemetry"
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>
                  <div className="ws-telemetry-row">
                    <span>Local Store</span>
                    <code>IndexedDB · {planet.slug}</code>
                  </div>
                  <div className="ws-telemetry-row">
                    <span>Transport</span>
                    <code>{connMode === "relay" ? "WS Relay + P2P" : "BroadcastChannel"}</code>
                  </div>
                  <div className="ws-telemetry-row">
                    <span>Cloud History</span>
                    <code>
                      {planet.lifecycle === "persistent" ? "Registry Only" : "None (Ephemeral)"}
                    </code>
                  </div>
                  <div className="ws-menu-divider" />
                  <div className="ws-pop-form-actions">
                    <button
                      type="button"
                      className={`ws-ctx-btn ${confirmClearData ? "is-danger" : ""}`}
                      onClick={() => {
                        if (!confirmClearData) {
                          setConfirmClearData(true);
                          return;
                        }
                        clearAllLocalOrbitData();
                        closeRailFlyout();
                        onExitHome();
                      }}
                    >
                      {confirmClearData ? "Confirm wipe?" : "Clear local data"}
                    </button>
                    <button
                      type="button"
                      className="ws-ctx-btn"
                      onClick={() => {
                        closeRailFlyout();
                        setModal("privacy");
                      }}
                    >
                      Full details
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className="ws-rail-btn ws-rail-hide ws-rail-collapse-btn"
              onClick={() => toggleRailCollapsed(true)}
              title="Collapse control bar (Ctrl+\)"
              aria-label="Collapse control bar"
            >
              <PanelLeftCloseIcon size={15} />
              <span className="ws-rail-lbl">Hide</span>
            </button>
          </div>

          {/* Dedicated Hidden File Inputs */}
          <input
            ref={orbitImportRef}
            type="file"
            accept=".orbit,.json"
            hidden
            onChange={(e) => void handleImportOrbit(e)}
          />
          <input
            ref={docxImportRef}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            hidden
            onChange={(e) => void handleImportDocx(e)}
          />
          <input
            ref={excalImportRef}
            type="file"
            accept=".excalidraw,.json"
            hidden
            onChange={(e) => void handleImportExcalidraw(e)}
          />
          <input
            ref={pdfImportRef}
            type="file"
            accept=".pdf,application/pdf"
            hidden
            onChange={(e) => void handleImportPdf(e)}
          />
        </aside>

        {railCollapsed && (
          <button
            ref={railReopenRef}
            type="button"
            className="ws-rail-reopen-tab"
            onClick={() => toggleRailCollapsed(false)}
            title="Expand control bar (Ctrl+\)"
            aria-label="Expand control bar"
          >
            <PanelLeftOpenIcon size={14} />
          </button>
        )}

        {/* Overlapping Bottom-Left Slide-Up Crew Drawer */}
        <CrewDrawer
          open={renderedFlyout === "crew"}
          geniePhase={flyoutPhase}
          genieDy={crewGenieDy}
          drawerRef={crewDrawerRef}
          peers={peers}
          localPeerId={syncClient?.localPeerId || ""}
          captainPeerId={captainPeerId}
          isCaptain={isCaptain}
          permissions={crewPermissions}
          onClose={closeRailFlyout}
          onToggleMute={handleToggleCrewMute}
          onToggleDocRestrict={handleToggleDocRestrict}
          onToggleBoardRestrict={handleToggleBoardRestrict}
          onToggleViewOnly={handleToggleViewOnly}
          onKickPeer={handleKickPeer}
          onOpenShare={() => {
            closeRailFlyout();
            setModal("share");
          }}
        />

        {/* Left-Rail macOS Genie Music Studio Window (Library, Search, Queue & Playlists) */}
        <MusicPanel
          open={renderedFlyout === "music"}
          geniePhase={flyoutPhase}
          genieDy={musicGenieDy}
          drawerRef={musicDrawerRef}
          onClose={closeRailFlyout}
          {...sharedMusicProps}
        />

        {/* Split Workspace Panes */}
        <main className="ws-body" ref={bodyRef}>
          {syncClient &&
            (isMobile ? (
              <section className="ws-pane">
                {mobileTab === "doc" && renderDocPanel()}
                {mobileTab === "board" && renderBoardPanel()}
                {mobileTab === "chat" && renderChatPanel(false)}
                {mobileTab === "music" && <MusicPanel isMobileSheet {...sharedMusicProps} />}
              </section>
            ) : layout.preset === "custom" ? (
              <CustomWorkspaceStage
                activePreset={customPreset}
                presetNonce={customPresetNonce}
                panels={{
                  doc: renderDocPanel(),
                  board: renderBoardPanel(),
                  chat: renderChatPanel(false),
                }}
              />
            ) : (
              visiblePanels.map((panelId, idx) => (
                <div key={panelId} style={{ display: "contents" }}>
                  <section
                    className={`ws-pane ${panelId === "chat" ? "ws-comms-col" : ""}`}
                    style={{ flex: `${getPanelWeight(panelId)} 1 0%` }}
                  >
                    {panelId === "doc" && renderDocPanel()}
                    {panelId === "board" && renderBoardPanel()}
                    {panelId === "chat" && (
                      <div className="ws-comms-chat-slot">
                        {renderChatPanel(!visiblePanels.includes("chat"))}
                      </div>
                    )}
                  </section>
                  {idx < visiblePanels.length - 1 && (
                    <div
                      className="ws-splitter"
                      role="separator"
                      aria-orientation="vertical"
                      onPointerDown={(e) => startResize(panelId, visiblePanels[idx + 1], e.clientX)}
                    />
                  )}
                </div>
              ))
            ))}
        </main>
      </div>

      <nav className="ws-mobile-tabs" aria-label="Mobile workspace tools">
        {(["doc", "board", "chat", "music"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className={`ws-mobile-tab ${mobileTab === tab ? "is-active" : ""}`}
            onClick={() => setMobileTab(tab)}
          >
            {tab === "doc" ? "Doc" : tab === "board" ? "Board" : tab === "chat" ? "Chat" : "Music"}
          </button>
        ))}
      </nav>

      <WorkspaceModals
        modal={modal}
        planet={planet}
        connectionMode={connMode}
        signedInUser={signedInUser}
        onClose={() => setModal(null)}
        onUpdatePlanet={(next) => setPlanet(upsertPlanet(next))}
        onRegenerateInvite={() => {
          const next = upsertPlanet({
            ...planet,
            inviteToken: Math.random().toString(36).slice(2, 8),
          });
          setPlanet(next);
          syncClient?.broadcastRoomControl("room-revoke", { inviteToken: next.inviteToken });
        }}
        onClaimAndSave={(ownerHandle, persistChat) => {
          const saved = claimPlanetOwnership(planet.slug, ownerHandle, persistChat);
          if (saved) setPlanet(saved);
          setModal(null);
          setBannerNote("Planet saved to your Dashboard.");
        }}
        onSignInHandle={onAuthUpdated}
        onPublishPlanet={(opts: {
          title: string;
          summary: string;
          category: PlanetCategory;
          mode: "snapshot" | "live";
          includeDoc: boolean;
          includeBoard: boolean;
          includeChat: boolean;
        }) => {
          const badges: string[] = [];
          if (opts.includeDoc) badges.push("DOC");
          if (opts.includeBoard) badges.push("BOARD");
          if (music?.playing) badges.push("AUDIO");
          const updated = upsertPlanet({
            ...planet,
            title: opts.title,
            description: opts.summary,
            category: opts.category,
            visibility: "public",
            lifecycle: "persistent",
            ownerHandle: signedInUser || planet.ownerHandle,
            published: {
              mode: opts.mode,
              includeDoc: opts.includeDoc,
              includeBoard: opts.includeBoard,
              includeChat: opts.includeChat,
              publishedAt: Date.now(),
              summary: opts.summary,
              badges,
            },
          });
          setPlanet(updated);
          setTitleDraft(updated.title);
          setModal(null);
          setBannerNote("Published selectively to Explore.");
        }}
        onUnpublishPlanet={() => {
          const updated = upsertPlanet({
            ...planet,
            visibility: "unlisted",
            published: undefined,
          });
          setPlanet(updated);
          setModal(null);
          setBannerNote("Unpublished from Explore immediately.");
        }}
        onDataCleared={() => {
          setModal(null);
          onExitHome();
        }}
      />
    </div>
  );
}
