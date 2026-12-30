import { useEffect, useRef, useState } from "react";
import { CloseIcon, MaximizeIcon, MinimizeIcon } from "./doc-icons.tsx";

export type CustomWindowId = "doc" | "board" | "chat";
export type CustomPresetId = "studio" | "grid" | "floating" | "writer" | "board-audio";

export const CUSTOM_PRESETS: ReadonlyArray<{
  id: CustomPresetId;
  label: string;
  title: string;
}> = [
  { id: "studio", label: "Studio", title: "Balanced 3-column studio arrangement" },
  { id: "grid", label: "Split Stack", title: "Full Document left with Board & Chat stacked right" },
  { id: "floating", label: "Floating", title: "Full Doc + Board with floating Room Chat" },
  { id: "writer", label: "Writer", title: "Wide Document focus with side Board & Chat" },
  { id: "board-audio", label: "Canvas+", title: "Expanded Spatial Board with side Doc & Chat" },
];

export interface CustomWindowState {
  id: CustomWindowId;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  z: number;
  minimized: boolean;
  maximized: boolean;
  hidden: boolean;
}

export type CustomWindowLayoutMap = Record<CustomWindowId, CustomWindowState>;

const CUSTOM_STORAGE_KEY = "orbit_ws_custom_windows_v2";

const WINDOW_META: Record<CustomWindowId, { label: string; tag: string }> = {
  doc: { label: "Document", tag: "DOC" },
  board: { label: "Spatial Board", tag: "BOARD" },
  chat: { label: "Room Chat", tag: "COMMS" },
};

const WINDOW_IDS: readonly CustomWindowId[] = ["doc", "board", "chat"];

function buildPreset(id: CustomPresetId): CustomWindowLayoutMap {
  if (id === "grid") {
    return {
      doc: { id: "doc", xPct: 0, yPct: 0, wPct: 49.6, hPct: 100, z: 1, minimized: false, maximized: false, hidden: false },
      board: { id: "board", xPct: 50.4, yPct: 0, wPct: 49.6, hPct: 58, z: 2, minimized: false, maximized: false, hidden: false },
      chat: { id: "chat", xPct: 50.4, yPct: 59, wPct: 49.6, hPct: 41, z: 3, minimized: false, maximized: false, hidden: false },
    };
  }
  if (id === "floating") {
    return {
      doc: { id: "doc", xPct: 0, yPct: 0, wPct: 49.6, hPct: 100, z: 1, minimized: false, maximized: false, hidden: false },
      board: { id: "board", xPct: 50.4, yPct: 0, wPct: 49.6, hPct: 100, z: 2, minimized: false, maximized: false, hidden: false },
      chat: { id: "chat", xPct: 68.5, yPct: 6, wPct: 30, hPct: 62, z: 5, minimized: false, maximized: false, hidden: false },
    };
  }
  if (id === "writer") {
    return {
      doc: { id: "doc", xPct: 0, yPct: 0, wPct: 58, hPct: 100, z: 2, minimized: false, maximized: false, hidden: false },
      board: { id: "board", xPct: 58.6, yPct: 0, wPct: 41.4, hPct: 54, z: 1, minimized: false, maximized: false, hidden: false },
      chat: { id: "chat", xPct: 58.6, yPct: 55, wPct: 41.4, hPct: 45, z: 3, minimized: false, maximized: false, hidden: false },
    };
  }
  if (id === "board-audio") {
    return {
      board: { id: "board", xPct: 0, yPct: 0, wPct: 63, hPct: 100, z: 2, minimized: false, maximized: false, hidden: false },
      doc: { id: "doc", xPct: 63.6, yPct: 0, wPct: 36.4, hPct: 55, z: 1, minimized: false, maximized: false, hidden: false },
      chat: { id: "chat", xPct: 63.6, yPct: 56, wPct: 36.4, hPct: 44, z: 3, minimized: false, maximized: false, hidden: false },
    };
  }
  return {
    doc: { id: "doc", xPct: 0, yPct: 0, wPct: 37, hPct: 100, z: 1, minimized: false, maximized: false, hidden: false },
    board: { id: "board", xPct: 37.5, yPct: 0, wPct: 40.5, hPct: 100, z: 2, minimized: false, maximized: false, hidden: false },
    chat: { id: "chat", xPct: 78.5, yPct: 0, wPct: 21.5, hPct: 100, z: 3, minimized: false, maximized: false, hidden: false },
  };
}

function loadSavedWindows(): CustomWindowLayoutMap {
  try {
    const raw = localStorage.getItem(CUSTOM_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CustomWindowLayoutMap>;
      const valid = WINDOW_IDS.every(
        (id) =>
          parsed[id] &&
          typeof parsed[id]?.xPct === "number" &&
          typeof parsed[id]?.yPct === "number" &&
          typeof parsed[id]?.wPct === "number" &&
          typeof parsed[id]?.hPct === "number"
      );
      if (valid) return parsed as CustomWindowLayoutMap;
    }
  } catch {
    // ignore storage errors
  }
  return buildPreset("studio");
}

export interface CustomWorkspaceStageProps {
  panels: Record<CustomWindowId, React.ReactNode>;
  activePreset: CustomPresetId;
  presetNonce: number;
}

export function CustomWorkspaceStage({
  panels,
  activePreset,
  presetNonce,
}: CustomWorkspaceStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const windowRefs = useRef<Partial<Record<CustomWindowId, HTMLElement | null>>>({});
  const [windows, setWindows] = useState<CustomWindowLayoutMap>(loadSavedWindows);
  const [activeId, setActiveId] = useState<CustomWindowId>("board");
  const [draggingId, setDraggingId] = useState<CustomWindowId | null>(null);
  const [pointerInteracting, setPointerInteracting] = useState(false);
  const [genieOutId, setGenieOutId] = useState<CustomWindowId | null>(null);
  const [genieInId, setGenieInId] = useState<CustomWindowId | null>(null);
  const lastNonceRef = useRef(presetNonce);
  const genieTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (genieTimerRef.current) window.clearTimeout(genieTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (presetNonce !== lastNonceRef.current) {
      lastNonceRef.current = presetNonce;
      setWindows(buildPreset(activePreset));
    }
  }, [activePreset, presetNonce]);

  useEffect(() => {
    try {
      localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(windows));
    } catch {
      // ignore storage errors
    }
  }, [windows]);

  const bringToFront = (id: CustomWindowId): void => {
    setActiveId(id);
    setWindows((prev) => {
      const maxZ = Math.max(...WINDOW_IDS.map((k) => prev[k].z), 4);
      if (prev[id].z === maxZ) return prev;
      return {
        ...prev,
        [id]: { ...prev[id], z: maxZ + 1 },
      };
    });
  };

  const toggleMinimize = (id: CustomWindowId): void => {
    setWindows((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        minimized: !prev[id].minimized,
        maximized: false,
      },
    }));
  };

  const toggleMaximize = (id: CustomWindowId): void => {
    setActiveId(id);
    setWindows((prev) => {
      const maxZ = Math.max(...WINDOW_IDS.map((k) => prev[k].z), 4);
      return {
        ...prev,
        [id]: {
          ...prev[id],
          maximized: !prev[id].maximized,
          minimized: false,
          z: maxZ + 1,
        },
      };
    });
  };

  const toggleHidden = (id: CustomWindowId, nextHidden: boolean): void => {
    if (genieTimerRef.current) {
      window.clearTimeout(genieTimerRef.current);
      genieTimerRef.current = null;
    }

    if (nextHidden) {
      setGenieOutId(id);
      setGenieInId((cur) => (cur === id ? null : cur));
      genieTimerRef.current = window.setTimeout(() => {
        setGenieOutId(null);
        setWindows((prev) => ({
          ...prev,
          [id]: {
            ...prev[id],
            hidden: true,
            minimized: false,
            maximized: false,
          },
        }));
      }, 240);
      return;
    }

    setGenieOutId((cur) => (cur === id ? null : cur));
    setGenieInId(id);
    genieTimerRef.current = window.setTimeout(() => setGenieInId(null), 320);

    setWindows((prev) => {
      const maxZ = Math.max(...WINDOW_IDS.map((k) => prev[k].z), 4);
      return {
        ...prev,
        [id]: {
          ...prev[id],
          hidden: false,
          minimized: false,
          maximized: false,
          z: maxZ + 1,
        },
      };
    });
    setActiveId(id);
  };

  const startDrag = (id: CustomWindowId, e: React.PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    const win = windows[id];
    if (win.maximized) return;
    const stage = stageRef.current;
    if (!stage) return;

    e.preventDefault();
    bringToFront(id);
    setDraggingId(id);
    setPointerInteracting(true);

    const rect = stage.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const initX = win.xPct;
    const initY = win.yPct;

    let prevX = e.clientX;
    let prevT = performance.now();
    let tilt = 0;

    const handle = e.currentTarget;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const onMove = (ev: PointerEvent): void => {
      const now = performance.now();
      const dt = Math.max(8, now - prevT);
      const vx = (ev.clientX - prevX) / dt;
      prevX = ev.clientX;
      prevT = now;

      tilt = tilt * 0.55 + Math.max(-4.5, Math.min(4.5, vx * 3.8)) * 0.45;
      const winEl = windowRefs.current[id];
      if (winEl) {
        winEl.style.setProperty("--drag-tilt", `${tilt.toFixed(2)}deg`);
      }

      const dxPct = ((ev.clientX - startX) / Math.max(320, rect.width)) * 100;
      const dyPct = ((ev.clientY - startY) / Math.max(240, rect.height)) * 100;
      const maxX = Math.max(0, 100 - win.wPct);
      const maxY = Math.max(0, 100 - (win.minimized ? 7 : win.hPct));
      const nextX = Math.round(Math.max(0, Math.min(maxX, initX + dxPct)) * 10) / 10;
      const nextY = Math.round(Math.max(0, Math.min(maxY, initY + dyPct)) * 10) / 10;
      setWindows((prev) => ({
        ...prev,
        [id]: { ...prev[id], xPct: nextX, yPct: nextY },
      }));
    };

    const onUp = (ev: PointerEvent): void => {
      const winEl = windowRefs.current[id];
      if (winEl) {
        winEl.style.setProperty("--drag-tilt", "0deg");
      }
      setDraggingId(null);
      setPointerInteracting(false);
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startResize = (
    id: CustomWindowId,
    edges: { right?: boolean; bottom?: boolean },
    e: React.PointerEvent<HTMLDivElement>
  ): void => {
    if (e.button !== 0) return;
    const win = windows[id];
    if (win.maximized || win.minimized) return;
    const stage = stageRef.current;
    if (!stage) return;

    e.preventDefault();
    e.stopPropagation();
    bringToFront(id);
    setPointerInteracting(true);

    const rect = stage.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const initW = win.wPct;
    const initH = win.hPct;

    const handle = e.currentTarget;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const onMove = (ev: PointerEvent): void => {
      const dxPct = ((ev.clientX - startX) / Math.max(320, rect.width)) * 100;
      const dyPct = ((ev.clientY - startY) / Math.max(240, rect.height)) * 100;
      const maxW = 100 - win.xPct;
      const maxH = 100 - win.yPct;
      const nextW = edges.right
        ? Math.round(Math.max(17, Math.min(maxW, initW + dxPct)) * 10) / 10
        : initW;
      const nextH = edges.bottom
        ? Math.round(Math.max(16, Math.min(maxH, initH + dyPct)) * 10) / 10
        : initH;

      setWindows((prev) => ({
        ...prev,
        [id]: { ...prev[id], wPct: nextW, hPct: nextH },
      }));
    };

    const onUp = (ev: PointerEvent): void => {
      setPointerInteracting(false);
      try {
        handle.releasePointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const hiddenWindows = WINDOW_IDS.filter((id) => windows[id].hidden);

  return (
    <div className="ws-custom-root flex flex-col flex-1 min-w-0 min-h-0">
      <div className="ws-custom-stage relative flex-1 min-w-0 min-h-0" ref={stageRef}>
        {WINDOW_IDS.map((id) => {
          const w = windows[id];
          const meta = WINDOW_META[id];
          const isFocused = activeId === id;
          const style: React.CSSProperties = w.maximized
            ? { left: "0%", top: "0%", width: "100%", height: "100%", zIndex: 40 }
            : w.minimized
              ? { left: `${w.xPct}%`, top: `${w.yPct}%`, width: `${w.wPct}%`, height: "34px", zIndex: w.z }
              : {
                  left: `${w.xPct}%`,
                  top: `${w.yPct}%`,
                  width: `${w.wPct}%`,
                  height: `${w.hPct}%`,
                  zIndex: w.z,
                };

          return (
            <section
              key={id}
              ref={(el) => {
                windowRefs.current[id] = el;
              }}
              className={`ws-custom-win ${isFocused ? "is-focused" : ""} ${w.maximized ? "is-maximized" : ""} ${w.minimized ? "is-minimized" : ""} ${draggingId === id ? "is-dragging" : ""} ${!pointerInteracting ? "is-ease-resize" : ""} ${genieOutId === id ? "is-genie-out" : ""} ${genieInId === id ? "is-genie-in" : ""}`}
              style={{
                ...style,
                display: w.hidden ? "none" : "flex",
              }}
              onPointerDown={() => bringToFront(id)}
              aria-label={`${meta.label} window`}
            >
              <header
                className="ws-custom-win-head select-none"
                onPointerDown={(e) => startDrag(id, e)}
                onDoubleClick={() => toggleMaximize(id)}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="ws-custom-win-grip" aria-hidden="true">
                    ⋮⋮
                  </span>
                  <span className="ws-custom-win-tag">{meta.tag}</span>
                  <span className="ws-custom-win-title truncate">{meta.label}</span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    className="ws-custom-ctrl"
                    onClick={() => toggleMinimize(id)}
                    title={w.minimized ? "Expand window" : "Minimize window"}
                    aria-label={w.minimized ? `Expand ${meta.label}` : `Minimize ${meta.label}`}
                  >
                    {w.minimized ? "+" : "−"}
                  </button>
                  <button
                    type="button"
                    className="ws-custom-ctrl"
                    onClick={() => toggleMaximize(id)}
                    title={w.maximized ? "Restore window" : "Maximize window"}
                    aria-label={w.maximized ? `Restore ${meta.label}` : `Maximize ${meta.label}`}
                  >
                    {w.maximized ? <MinimizeIcon size={11} /> : <MaximizeIcon size={11} />}
                  </button>
                  <button
                    type="button"
                    className="ws-custom-ctrl is-close"
                    onClick={() => toggleHidden(id, true)}
                    title={`Hide ${meta.label}`}
                    aria-label={`Hide ${meta.label}`}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              </header>

              <div
                className="ws-custom-win-body"
                style={{ display: w.minimized ? "none" : "flex" }}
              >
                {panels[id]}
              </div>

              {!w.maximized && !w.minimized && (
                <>
                  <div
                    className="ws-custom-resize-e"
                    onPointerDown={(e) => startResize(id, { right: true }, e)}
                    aria-hidden="true"
                  />
                  <div
                    className="ws-custom-resize-s"
                    onPointerDown={(e) => startResize(id, { bottom: true }, e)}
                    aria-hidden="true"
                  />
                  <div
                    className="ws-custom-resize-se"
                    onPointerDown={(e) => startResize(id, { right: true, bottom: true }, e)}
                    title="Resize window"
                    aria-hidden="true"
                  />
                </>
              )}
            </section>
          );
        })}

        {hiddenWindows.length > 0 && (
          <div className="ws-custom-restore-dock">
            {hiddenWindows.map((id) => (
              <button
                key={id}
                type="button"
                className="ws-ctx-btn"
                onClick={() => toggleHidden(id, false)}
                title={`Restore ${WINDOW_META[id].label}`}
              >
                + {WINDOW_META[id].label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
