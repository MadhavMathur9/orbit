import { useCallback, useEffect, useRef, useState } from "react";
import {
  Excalidraw,
  FONT_FAMILY,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  getNonDeletedElements,
  getSceneVersion,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import * as Y from "yjs";
import type { PlanetRecord, StarterBoardNode } from "../planet-store.ts";
import type { OrbitTheme } from "../theme.ts";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowIcon,
  ChevronDownIcon,
  CloseIcon,
  DiamondIcon,
  EllipseIcon,
  EraserIcon,
  FitIcon,
  GridIcon,
  HandIcon,
  LineIcon,
  LockIcon,
  PenIcon,
  PointerIcon,
  RectIcon,
  RedoIcon,
  SparklesIcon,
  TextToolIcon,
  TrashIcon,
  UndoIcon,
  UnlockIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./doc-icons.tsx";
import { generateBoardDrawing } from "./board-ai.ts";
import { FontPickerPopover } from "./FontPickerPopover.tsx";
import { markdownToRichHtml } from "./markdown-render.ts";
import {
  attachExcalidrawFontMap,
  getBoardFontNameById,
  loadGoogleFont,
  registerBoardGoogleFont,
  type PublicFontSpec,
} from "./google-fonts.ts";
import { OdometerNumber, ReasoningScroll } from "./motion-primitives.tsx";
import { NebulaOrbIndicator } from "./NebulaOrbIndicator.tsx";

attachExcalidrawFontMap(FONT_FAMILY as unknown as Record<string, number>);

export interface BoardExportHandle {
  getElements: () => unknown[];
  exportPng: () => Promise<Blob | null>;
  exportSvg: () => Promise<Blob | null>;
  exportExcalidraw: () => Blob;
  loadElements: (elements: unknown[]) => void;
  appendElements: (elements: unknown[], focusNew?: boolean) => void;
}

interface BoardPanelProps {
  ydoc: Y.Doc;
  planet: PlanetRecord;
  liveTitle?: string;
  exportRef: React.MutableRefObject<BoardExportHandle | null>;
  getDocContext?: () => string;
  onAiStreamingChange?: (streaming: boolean) => void;
  onBanner?: (text: string, tone?: "info" | "cobalt") => void;
  readOnly?: boolean;
  theme?: OrbitTheme;
}

type BoardToolType =
  | "selection"
  | "hand"
  | "rectangle"
  | "diamond"
  | "ellipse"
  | "arrow"
  | "line"
  | "freedraw"
  | "text"
  | "eraser";

interface ExcalidrawApiLike {
  getSceneElements: () => readonly unknown[];
  getAppState: () => Record<string, unknown>;
  getFiles: () => Record<string, unknown>;
  updateScene: (scene: {
    elements?: readonly unknown[];
    appState?: Record<string, unknown>;
  }) => void;
  setActiveTool?: (tool: { type: BoardToolType; locked?: boolean }) => void;
  scrollToContent?: (
    target?: unknown,
    opts?: { fitToViewport?: boolean; viewportZoomFactor?: number; animate?: boolean }
  ) => void;
  refresh?: () => void;
  resetScene?: () => void;
}

function normalizeLegacyDarkStrokes(raw: unknown[]): unknown[] {
  let changed = false;
  const next = raw.map((item) => {
    if (
      item &&
      typeof item === "object" &&
      (item as { strokeColor?: string }).strokeColor === "#F5F5F7"
    ) {
      changed = true;
      return { ...(item as Record<string, unknown>), strokeColor: "#1e1e1e" };
    }
    return item;
  });
  return changed ? next : raw;
}

function buildStarterElements(nodes: StarterBoardNode[]): unknown[] {
  const skeletons = nodes.map((n) => {
    const base: Record<string, unknown> = {
      id: n.id,
      type: n.type,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      strokeColor: "#1e1e1e",
      backgroundColor: "transparent",
      strokeWidth: 1.5,
      roughness: 0,
    };
    if (n.text) {
      base.label = {
        text: n.text,
        strokeColor: "#1e1e1e",
        fontSize: 13.5,
        fontFamily: 2,
      };
    }
    return base;
  });
  return convertToExcalidrawElements(
    skeletons as Parameters<typeof convertToExcalidrawElements>[0],
    { regenerateIds: false }
  );
}

interface BoardStyleState {
  strokeColor: string;
  backgroundColor: string;
  fillStyle: "solid" | "hachure" | "cross-hatch";
  strokeWidth: number;
  strokeStyle: "solid" | "dashed" | "dotted";
  roundness: "sharp" | "round";
  opacity: number;
  fontFamily: number;
  fontSize: number;
  textAlign: "left" | "center" | "right";
  selectedCount: number;
  hasSelectedText: boolean;
  hasSelectedShape: boolean;
}

type StylePopoverKind = "fill" | "stroke" | "font" | "opacity" | "layers" | null;

const STROKE_SWATCHES: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "#1e1e1e", label: "Ink" },
  { hex: "#64748b", label: "Slate" },
  { hex: "#2563eb", label: "Cobalt" },
  { hex: "#dc2626", label: "Crimson" },
  { hex: "#16a34a", label: "Emerald" },
  { hex: "#d97706", label: "Amber" },
];

const FILL_SWATCHES: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "transparent", label: "None" },
  { hex: "#eff6ff", label: "Ice Blue" },
  { hex: "#f1f5f9", label: "Slate Wash" },
  { hex: "#fef3c7", label: "Warm Sand" },
  { hex: "#dcfce7", label: "Soft Mint" },
  { hex: "#ffe4e6", label: "Soft Rose" },
];

const BOARD_FONT_SIZES: ReadonlyArray<{ label: string; px: number }> = [
  { label: "S", px: 16 },
  { label: "M", px: 20 },
  { label: "L", px: 28 },
  { label: "XL", px: 36 },
];

const TOOL_BUTTONS: ReadonlyArray<{
  id: BoardToolType;
  label: string;
  keyHint: string;
  Icon: React.ComponentType<{ size?: number }>;
}> = [
  { id: "hand", label: "Pan canvas", keyHint: "H", Icon: HandIcon },
  { id: "selection", label: "Select", keyHint: "1", Icon: PointerIcon },
  { id: "rectangle", label: "Rectangle", keyHint: "2", Icon: RectIcon },
  { id: "diamond", label: "Diamond", keyHint: "3", Icon: DiamondIcon },
  { id: "ellipse", label: "Ellipse", keyHint: "4", Icon: EllipseIcon },
  { id: "arrow", label: "Arrow", keyHint: "5", Icon: ArrowIcon },
  { id: "line", label: "Line", keyHint: "6", Icon: LineIcon },
  { id: "freedraw", label: "Freehand", keyHint: "7", Icon: PenIcon },
  { id: "text", label: "Text", keyHint: "8", Icon: TextToolIcon },
  { id: "eraser", label: "Eraser", keyHint: "0", Icon: EraserIcon },
];

const BOARD_AI_PRESETS: ReadonlyArray<{ label: string; prompt: string }> = [
  {
    label: "Architecture",
    prompt: "Draw a clean web app architecture with client, API gateway, worker queue, cache, and database",
  },
  {
    label: "Flowchart",
    prompt: "Draw a user signup and onboarding flowchart with verification and error branches",
  },
  {
    label: "Mindmap",
    prompt: "Create a radial mindmap for a product launch covering product, design, engineering, and launch",
  },
  {
    label: "Wireframe",
    prompt: "Sketch a clean SaaS dashboard wireframe with sidebar, header bar, 3 metric cards, and main table",
  },
  {
    label: "From Doc",
    prompt: "Visualize the key ideas, architecture, and workflow from this Planet's document as a clean diagram",
  },
];

export function BoardPanel({
  ydoc,
  planet,
  liveTitle,
  exportRef,
  getDocContext,
  onAiStreamingChange,
  onBanner,
  readOnly = false,
  theme = "dark",
}: BoardPanelProps) {
  const apiRef = useRef<ExcalidrawApiLike | null>(null);
  const undoMgrRef = useRef<Y.UndoManager | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastVersionRef = useRef<number>(0);
  const applyingRemoteRef = useRef<boolean>(false);
  const didFitInitialRef = useRef<boolean>(false);
  const userInteractedRef = useRef<boolean>(false);

  const [activeTool, setActiveToolState] = useState<BoardToolType>("selection");
  const [toolLocked, setToolLocked] = useState(false);
  const [gridEnabled, setGridEnabled] = useState(false);
  const [elementCount, setElementCount] = useState(0);
  const [zoomPct, setZoomPct] = useState(100);
  const [confirmClear, setConfirmClear] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [stylePopover, setStylePopover] = useState<StylePopoverKind>(null);
  const styleBarRef = useRef<HTMLDivElement | null>(null);

  // Nebula Spatial Drawing Bar
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiThought, setAiThought] = useState("");
  const [aiError, setAiError] = useState("");
  const [aiPlacement, setAiPlacement] = useState<"append" | "replace">("append");
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onAiStreamingChange?.(aiBusy);
    return () => {
      if (aiBusy) onAiStreamingChange?.(false);
    };
  }, [aiBusy, onAiStreamingChange]);

  useEffect(() => {
    if (aiOpen) {
      setStylePopover(null);
      window.setTimeout(() => aiInputRef.current?.focus(), 40);
    }
  }, [aiOpen]);

  useEffect(() => {
    return () => {
      aiAbortRef.current?.abort();
    };
  }, []);
  const [boardStyle, setBoardStyle] = useState<BoardStyleState>({
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roundness: "round",
    opacity: 100,
    fontFamily: 2,
    fontSize: 20,
    textAlign: "left",
    selectedCount: 0,
    hasSelectedText: false,
    hasSelectedShape: false,
  });

  useEffect(() => {
    if (!stylePopover) return;
    const onDown = (e: PointerEvent) => {
      if (styleBarRef.current?.contains(e.target as Node)) return;
      setStylePopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setStylePopover(null);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [stylePopover]);

  useEffect(() => {
    if (!confirmClear) return;
    const t = window.setTimeout(() => setConfirmClear(false), 2600);
    return () => window.clearTimeout(t);
  }, [confirmClear]);

  // Subtle cobalt dot-matrix hover feedback over the board canvas
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = dotCanvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let pointerX = -9999;
    let pointerY = -9999;
    let inside = false;
    let rafId = 0;

    const drawDots = () => {
      rafId = 0;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (w <= 0 || h <= 0) return;

      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const step = 26;
      const radius = 96;
      const rSq = radius * radius;
      const isLight = theme === "light";

      ctx.fillStyle = isLight ? "rgba(15, 23, 42, 0.14)" : "rgba(161, 161, 170, 0.14)";
      ctx.beginPath();
      for (let y = 18; y < h; y += step) {
        for (let x = 18; x < w; x += step) {
          if (inside && !reduceMotion) {
            const dx = x - pointerX;
            const dy = y - pointerY;
            if (dx * dx + dy * dy < rSq) continue;
          }
          ctx.rect(x - 0.75, y - 0.75, 1.5, 1.5);
        }
      }
      ctx.fill();

      if (inside && !reduceMotion) {
        const minX = Math.max(18, Math.floor((pointerX - radius) / step) * step + 18);
        const maxX = Math.min(w, pointerX + radius);
        const minY = Math.max(18, Math.floor((pointerY - radius) / step) * step + 18);
        const maxY = Math.min(h, pointerY + radius);

        for (let y = minY; y <= maxY; y += step) {
          for (let x = minX; x <= maxX; x += step) {
            const dist = Math.hypot(x - pointerX, y - pointerY);
            if (dist >= radius) continue;
            const t = 1 - dist / radius;
            const ease = t * t;
            ctx.fillStyle = isLight
              ? `rgba(37, 99, 235, ${(0.22 + ease * 0.56).toFixed(3)})`
              : `rgba(59, 130, 246, ${(0.16 + ease * 0.44).toFixed(3)})`;
            const dotSize = 1.5 + ease * 1.1;
            ctx.fillRect(x - dotSize / 2, y - dotSize / 2, dotSize, dotSize);
          }
        }
      }
    };

    const scheduleDraw = () => {
      if (!rafId) rafId = window.requestAnimationFrame(drawDots);
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = wrap.getBoundingClientRect();
      pointerX = e.clientX - rect.left;
      pointerY = e.clientY - rect.top;
      inside = true;
      scheduleDraw();
    };

    const onPointerLeave = () => {
      inside = false;
      pointerX = -9999;
      pointerY = -9999;
      scheduleDraw();
    };

    let refitTimer = 0;
    const ro = new ResizeObserver(() => {
      scheduleDraw();
      if (userInteractedRef.current) return;
      window.clearTimeout(refitTimer);
      refitTimer = window.setTimeout(() => {
        const curApi = apiRef.current;
        if (!curApi || userInteractedRef.current) return;
        const els = curApi.getSceneElements();
        if (els.length > 0) {
          curApi.refresh?.();
          curApi.scrollToContent?.(els, {
            fitToViewport: true,
            viewportZoomFactor: 0.85,
            animate: false,
          });
        }
      }, 140);
    });
    const onUserInteract = () => {
      userInteractedRef.current = true;
    };
    ro.observe(wrap);
    wrap.addEventListener("pointerdown", onUserInteract, { passive: true });
    wrap.addEventListener("wheel", onUserInteract, { passive: true });
    wrap.addEventListener("pointermove", onPointerMove, { passive: true });
    wrap.addEventListener("pointerleave", onPointerLeave, { passive: true });
    scheduleDraw();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.clearTimeout(refitTimer);
      ro.disconnect();
      wrap.removeEventListener("pointerdown", onUserInteract);
      wrap.removeEventListener("wheel", onUserInteract);
      wrap.removeEventListener("pointermove", onPointerMove);
      wrap.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [theme]);

  // Yjs CRDT synchronization + UndoManager
  useEffect(() => {
    didFitInitialRef.current = false;
    const boardMap = ydoc.getMap("board");
    const um = new Y.UndoManager(boardMap, {
      trackedOrigins: new Set([null]),
    });
    undoMgrRef.current = um;

    const refreshUndoState = () => {
      setCanUndo(um.undoStack.length > 0);
      setCanRedo(um.redoStack.length > 0);
    };
    um.on("stack-item-added", refreshUndoState);
    um.on("stack-item-popped", refreshUndoState);

    const scheduleInitialFit = (els: readonly unknown[]) => {
      if (didFitInitialRef.current || els.length === 0) return;
      didFitInitialRef.current = true;
      window.setTimeout(() => {
        const curApi = apiRef.current;
        if (!curApi || userInteractedRef.current) return;
        curApi.refresh?.();
        curApi.scrollToContent?.(curApi.getSceneElements(), {
          fitToViewport: true,
          viewportZoomFactor: 0.85,
          animate: false,
        });
      }, 160);
    };

    const applyRemoteToCanvas = (fitIfFirst = false): void => {
      const api = apiRef.current;
      if (!api) return;
      const raw = boardMap.get("elements");
      if (!Array.isArray(raw)) return;
      const normalized = normalizeLegacyDarkStrokes(raw);
      for (const item of normalized) {
        if (item && typeof item === "object" && typeof (item as { fontFamily?: unknown }).fontFamily === "number") {
          const fname = getBoardFontNameById((item as { fontFamily: number }).fontFamily);
          if (fname && fname !== "Helvetica" && fname !== "Excalifont" && fname !== "Cascadia" && fname !== "Virgil") {
            void loadGoogleFont(fname).then(() => apiRef.current?.refresh?.());
          }
        }
      }
      const remoteVer = getSceneVersion(normalized as Parameters<typeof getSceneVersion>[0]);
      setElementCount(normalized.length);
      if (remoteVer !== lastVersionRef.current) {
        applyingRemoteRef.current = true;
        lastVersionRef.current = remoteVer;
        api.updateScene({ elements: normalized });
        if (normalized !== raw) {
          boardMap.set("elements", normalized);
        }
        window.setTimeout(() => {
          applyingRemoteRef.current = false;
        }, 24);
      }
      if (fitIfFirst) {
        scheduleInitialFit(normalized);
      }
    };

    const observer = (): void => applyRemoteToCanvas(false);
    boardMap.observe(observer);

    const seedTimer = window.setTimeout(() => {
      const existing = boardMap.get("elements");
      if (Array.isArray(existing) && existing.length > 0) {
        applyRemoteToCanvas(true);
        return;
      }
      const meta = ydoc.getMap("meta");
      if (!meta.get("boardSeeded") && planet.starter?.boardNodes?.length) {
        const els = buildStarterElements(planet.starter.boardNodes);
        ydoc.transact(() => {
          meta.set("boardSeeded", true);
          boardMap.set("elements", els);
        }, "seed");
        applyRemoteToCanvas(true);
      } else {
        meta.set("boardSeeded", true);
      }
    }, 240);

    return () => {
      window.clearTimeout(seedTimer);
      boardMap.unobserve(observer);
      um.off("stack-item-added", refreshUndoState);
      um.off("stack-item-popped", refreshUndoState);
      um.destroy();
      undoMgrRef.current = null;
    };
  }, [ydoc, planet.slug, planet.starter]);

  useEffect(() => {
    exportRef.current = {
      getElements: () => {
        const api = apiRef.current;
        if (!api) return [];
        return [
          ...getNonDeletedElements(
            api.getSceneElements() as Parameters<typeof getNonDeletedElements>[0]
          ),
        ];
      },
      exportPng: async () => {
        const api = apiRef.current;
        if (!api) return null;
        const elements = getNonDeletedElements(
          api.getSceneElements() as Parameters<typeof getNonDeletedElements>[0]
        );
        return await exportToBlob({
          elements,
          appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: true },
          files: api.getFiles() as Parameters<typeof exportToBlob>[0]["files"],
          mimeType: "image/png",
        });
      },
      exportSvg: async () => {
        const api = apiRef.current;
        if (!api) return null;
        const elements = getNonDeletedElements(
          api.getSceneElements() as Parameters<typeof getNonDeletedElements>[0]
        );
        const svgEl = await exportToSvg({
          elements,
          appState: { ...api.getAppState(), exportBackground: true, exportWithDarkMode: true },
          files: api.getFiles() as Parameters<typeof exportToSvg>[0]["files"],
        });
        const xml = new XMLSerializer().serializeToString(svgEl);
        return new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
      },
      exportExcalidraw: () => {
        const api = apiRef.current;
        const elements = api
          ? [
              ...getNonDeletedElements(
                api.getSceneElements() as Parameters<typeof getNonDeletedElements>[0]
              ),
            ]
          : [];
        const payload = {
          type: "excalidraw",
          version: 2,
          source: "https://orbit.local",
          elements,
          appState: {
            viewBackgroundColor: "#0a0a0c",
          },
          files: api?.getFiles() || {},
        };
        return new Blob([JSON.stringify(payload, null, 2)], {
          type: "application/json;charset=utf-8",
        });
      },
      loadElements: (elements: unknown[]) => {
        const boardMap = ydoc.getMap("board");
        const ver = getSceneVersion(elements as Parameters<typeof getSceneVersion>[0]);
        lastVersionRef.current = ver;
        setElementCount(elements.length);
        ydoc.transact(() => {
          boardMap.set("elements", elements);
        });
        apiRef.current?.updateScene({ elements });
        window.setTimeout(() => {
          const curApi = apiRef.current;
          if (!curApi) return;
          curApi.refresh?.();
          curApi.scrollToContent?.(curApi.getSceneElements(), {
            fitToViewport: true,
            viewportZoomFactor: 0.85,
            animate: true,
          });
        }, 120);
      },
      appendElements: (newElements: unknown[], focusNew = true) => {
        const curApi = apiRef.current;
        const boardMap = ydoc.getMap("board");
        const existing = curApi
          ? [
              ...getNonDeletedElements(
                curApi.getSceneElements() as Parameters<typeof getNonDeletedElements>[0]
              ),
            ]
          : Array.isArray(boardMap.get("elements"))
            ? [...(boardMap.get("elements") as unknown[])]
            : [];
        const merged = [...existing, ...newElements];
        const ver = getSceneVersion(merged as Parameters<typeof getSceneVersion>[0]);
        lastVersionRef.current = ver;
        setElementCount(merged.length);
        ydoc.transact(() => {
          boardMap.set("elements", merged);
        });
        curApi?.updateScene({ elements: merged });
        window.setTimeout(() => {
          const apiNow = apiRef.current;
          if (!apiNow) return;
          apiNow.refresh?.();
          apiNow.scrollToContent?.(focusNew && newElements.length ? newElements : apiNow.getSceneElements(), {
            fitToViewport: true,
            viewportZoomFactor: 0.84,
            animate: true,
          });
        }, 120);
      },
    };
  }, [exportRef, ydoc]);

  const runBoardNebulaDraw = useCallback(
    async (promptOverride?: string): Promise<void> => {
      const cleanPrompt = (promptOverride ?? aiPrompt).trim();
      if (!cleanPrompt || aiBusy || readOnly) return;

      aiAbortRef.current?.abort();
      const ac = new AbortController();
      aiAbortRef.current = ac;
      setAiBusy(true);
      setAiError("");
      setAiThought("");
      userInteractedRef.current = true;

      try {
        const existing = exportRef.current?.getElements() || [];
        const result = await generateBoardDrawing({
          prompt: cleanPrompt,
          ydoc,
          planetTitle: liveTitle || planet.title,
          existingElements: existing,
          docText: getDocContext?.() || "",
          placement: aiPlacement,
          signal: ac.signal,
          onThought: (_d, full) => setAiThought(full),
        });

        if (aiPlacement === "replace") {
          exportRef.current?.loadElements(result.elements);
        } else {
          exportRef.current?.appendElements(result.elements, true);
        }

        setAiPrompt("");
        setAiThought("");
        setAiOpen(false);
        onBanner?.(result.summary, "cobalt");
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          setAiError("");
        } else {
          setAiError(err instanceof Error ? err.message : "Nebula drawing failed.");
        }
      } finally {
        if (aiAbortRef.current === ac) aiAbortRef.current = null;
        setAiBusy(false);
      }
    },
    [aiBusy, aiPlacement, aiPrompt, exportRef, getDocContext, liveTitle, onBanner, planet.title, readOnly, ydoc]
  );

  const handleChange = useCallback(
    (elements: readonly unknown[], appState: Record<string, unknown>): void => {
      const toolInfo = appState?.activeTool as { type?: string; locked?: boolean } | undefined;
      if (toolInfo?.type) {
        setActiveToolState(toolInfo.type as BoardToolType);
      }
      if (typeof toolInfo?.locked === "boolean") {
        setToolLocked(toolInfo.locked);
      }
      const zoomObj = appState?.zoom as { value?: number } | undefined;
      if (typeof zoomObj?.value === "number") {
        setZoomPct(Math.round(zoomObj.value * 100));
      }

      // Sync custom floating style bar state from active Excalidraw appState + selected elements
      const selectedMap = (appState?.selectedElementIds as Record<string, boolean> | undefined) || {};
      const selectedEls = (elements as Array<Record<string, unknown>>).filter(
        (el) => Boolean(el && !el.isDeleted && selectedMap[String(el.id || "")])
      );
      const primary = selectedEls[0];
      const hasSelectedText = selectedEls.some(
        (el) => el.type === "text" || Boolean(el.boundElements && Array.isArray(el.boundElements))
      );
      const hasSelectedShape = selectedEls.some(
        (el) => el.type === "rectangle" || el.type === "diamond" || el.type === "ellipse" || el.type === "freedraw"
      );

      setBoardStyle((prev) => {
        const nextStroke = String(primary?.strokeColor || appState?.currentItemStrokeColor || prev.strokeColor);
        const nextBg = String(primary?.backgroundColor || appState?.currentItemBackgroundColor || prev.backgroundColor);
        const nextFill = ((primary?.fillStyle || appState?.currentItemFillStyle || prev.fillStyle) as BoardStyleState["fillStyle"]);
        const nextWidth = Number(primary?.strokeWidth || appState?.currentItemStrokeWidth || prev.strokeWidth);
        const nextStrokeStyle = ((primary?.strokeStyle || appState?.currentItemStrokeStyle || prev.strokeStyle) as BoardStyleState["strokeStyle"]);
        const rawRound = primary ? primary.roundness : appState?.currentItemRoundness;
        const nextRound: "sharp" | "round" = rawRound === null || rawRound === "sharp" ? "sharp" : "round";
        const nextOpacity = Math.round(Number(primary?.opacity ?? appState?.currentItemOpacity ?? prev.opacity));
        const nextFontFamily = Number(
          (primary?.type === "text" ? primary.fontFamily : undefined) ??
            appState?.currentItemFontFamily ??
            prev.fontFamily
        );
        const nextFontSize = Number(
          (primary?.type === "text" ? primary.fontSize : undefined) ??
            appState?.currentItemFontSize ??
            prev.fontSize
        );
        const nextAlign = ((primary?.type === "text" ? primary.textAlign : undefined) ||
          appState?.currentItemTextAlign ||
          prev.textAlign) as "left" | "center" | "right";

        if (
          prev.strokeColor === nextStroke &&
          prev.backgroundColor === nextBg &&
          prev.fillStyle === nextFill &&
          prev.strokeWidth === nextWidth &&
          prev.strokeStyle === nextStrokeStyle &&
          prev.roundness === nextRound &&
          prev.opacity === nextOpacity &&
          prev.fontFamily === nextFontFamily &&
          prev.fontSize === nextFontSize &&
          prev.textAlign === nextAlign &&
          prev.selectedCount === selectedEls.length &&
          prev.hasSelectedText === hasSelectedText &&
          prev.hasSelectedShape === hasSelectedShape
        ) {
          return prev;
        }
        return {
          strokeColor: nextStroke,
          backgroundColor: nextBg,
          fillStyle: nextFill,
          strokeWidth: nextWidth,
          strokeStyle: nextStrokeStyle,
          roundness: nextRound,
          opacity: nextOpacity,
          fontFamily: nextFontFamily,
          fontSize: nextFontSize,
          textAlign: nextAlign,
          selectedCount: selectedEls.length,
          hasSelectedText,
          hasSelectedShape,
        };
      });

      if (applyingRemoteRef.current || readOnly) return;
      const clean = getNonDeletedElements(
        elements as Parameters<typeof getNonDeletedElements>[0]
      );
      const ver = getSceneVersion(clean);
      if (ver === lastVersionRef.current) return;
      lastVersionRef.current = ver;
      setElementCount(clean.length);
      ydoc.getMap("board").set("elements", clean);
    },
    [readOnly, ydoc]
  );

  const selectTool = (tool: BoardToolType): void => {
    setActiveToolState(tool);
    apiRef.current?.setActiveTool?.({ type: tool, locked: toolLocked });
  };

  const toggleLock = (): void => {
    const nextLocked = !toolLocked;
    setToolLocked(nextLocked);
    apiRef.current?.setActiveTool?.({ type: activeTool, locked: nextLocked });
  };

  const adjustZoom = (delta: number): void => {
    const api = apiRef.current;
    if (!api) return;
    const current = Number((api.getAppState().zoom as { value?: number } | undefined)?.value || 1);
    const next = Math.max(0.25, Math.min(3, Math.round((current + delta) * 10) / 10));
    api.updateScene({ appState: { zoom: { value: next } } });
    setZoomPct(Math.round(next * 100));
  };

  const resetZoom = (): void => {
    apiRef.current?.updateScene({ appState: { zoom: { value: 1 } } });
    setZoomPct(100);
  };

  const handleFitView = (): void => {
    const api = apiRef.current;
    if (!api) return;
    api.scrollToContent?.(api.getSceneElements(), {
      fitToViewport: true,
      viewportZoomFactor: 0.85,
      animate: false,
    });
  };

  const handleClearCanvas = (): void => {
    if (readOnly) return;
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    lastVersionRef.current = 0;
    setElementCount(0);
    apiRef.current?.resetScene?.();
    ydoc.getMap("board").set("elements", []);
  };

  const applyBoardStylePatch = useCallback(
    (patch: Partial<Omit<BoardStyleState, "selectedCount" | "hasSelectedText" | "hasSelectedShape">>) => {
      const api = apiRef.current;
      if (!api || readOnly) return;
      const appState = api.getAppState();
      const selectedMap = (appState.selectedElementIds as Record<string, boolean> | undefined) || {};
      const nextAppState: Record<string, unknown> = {};

      if (patch.strokeColor !== undefined) nextAppState.currentItemStrokeColor = patch.strokeColor;
      if (patch.backgroundColor !== undefined) nextAppState.currentItemBackgroundColor = patch.backgroundColor;
      if (patch.fillStyle !== undefined) nextAppState.currentItemFillStyle = patch.fillStyle;
      if (patch.strokeWidth !== undefined) nextAppState.currentItemStrokeWidth = patch.strokeWidth;
      if (patch.strokeStyle !== undefined) nextAppState.currentItemStrokeStyle = patch.strokeStyle;
      if (patch.roundness !== undefined) nextAppState.currentItemRoundness = patch.roundness;
      if (patch.opacity !== undefined) nextAppState.currentItemOpacity = patch.opacity;
      if (patch.fontFamily !== undefined) nextAppState.currentItemFontFamily = patch.fontFamily;
      if (patch.fontSize !== undefined) nextAppState.currentItemFontSize = patch.fontSize;
      if (patch.textAlign !== undefined) nextAppState.currentItemTextAlign = patch.textAlign;

      const allEls = api.getSceneElements() as Array<Record<string, unknown>>;
      const selectedIds = new Set(Object.keys(selectedMap).filter((id) => selectedMap[id]));
      let touched = false;

      const updatedEls =
        selectedIds.size > 0
          ? allEls.map((el) => {
              const isSelected = selectedIds.has(String(el.id || ""));
              const isBoundChild = Boolean(el.containerId && selectedIds.has(String(el.containerId)));
              if (!isSelected && !isBoundChild) return el;
              touched = true;
              const next: Record<string, unknown> = { ...el, version: Number(el.version || 1) + 1 };
              if (isSelected) {
                if (patch.strokeColor !== undefined) next.strokeColor = patch.strokeColor;
                if (patch.backgroundColor !== undefined) next.backgroundColor = patch.backgroundColor;
                if (patch.fillStyle !== undefined) next.fillStyle = patch.fillStyle;
                if (patch.strokeWidth !== undefined) next.strokeWidth = patch.strokeWidth;
                if (patch.strokeStyle !== undefined) next.strokeStyle = patch.strokeStyle;
                if (patch.roundness !== undefined) {
                  next.roundness = patch.roundness === "round" ? { type: 3 } : null;
                }
                if (patch.opacity !== undefined) next.opacity = patch.opacity;
              }
              if (el.type === "text") {
                if (patch.fontFamily !== undefined) next.fontFamily = patch.fontFamily;
                if (patch.fontSize !== undefined) next.fontSize = patch.fontSize;
                if (patch.textAlign !== undefined) next.textAlign = patch.textAlign;
                if (patch.strokeColor !== undefined && isBoundChild) next.strokeColor = patch.strokeColor;
              }
              return next;
            })
          : undefined;

      api.updateScene({
        appState: nextAppState,
        ...(touched && updatedEls ? { elements: updatedEls } : {}),
      });

      setBoardStyle((prev) => ({ ...prev, ...patch }));

      if (touched && updatedEls) {
        const clean = getNonDeletedElements(
          updatedEls as unknown as Parameters<typeof getNonDeletedElements>[0]
        );
        lastVersionRef.current = getSceneVersion(clean);
        ydoc.getMap("board").set("elements", clean);
      }
    },
    [readOnly, ydoc]
  );

  const reorderSelectedLayer = useCallback(
    (dir: "back" | "backward" | "forward" | "front") => {
      const api = apiRef.current;
      if (!api || readOnly) return;
      const appState = api.getAppState();
      const selectedMap = (appState.selectedElementIds as Record<string, boolean> | undefined) || {};
      const selectedIds = new Set(Object.keys(selectedMap).filter((id) => selectedMap[id]));
      if (selectedIds.size === 0) return;

      const list = [...(api.getSceneElements() as Array<Record<string, unknown>>)];
      const isSel = (el: Record<string, unknown>) => selectedIds.has(String(el.id || ""));

      if (dir === "back") {
        const sel = list.filter(isSel);
        const rest = list.filter((el) => !isSel(el));
        list.splice(0, list.length, ...sel, ...rest);
      } else if (dir === "front") {
        const sel = list.filter(isSel);
        const rest = list.filter((el) => !isSel(el));
        list.splice(0, list.length, ...rest, ...sel);
      } else if (dir === "backward") {
        for (let i = 1; i < list.length; i++) {
          if (isSel(list[i]) && !isSel(list[i - 1])) {
            [list[i - 1], list[i]] = [list[i], list[i - 1]];
          }
        }
      } else if (dir === "forward") {
        for (let i = list.length - 2; i >= 0; i--) {
          if (isSel(list[i]) && !isSel(list[i + 1])) {
            [list[i + 1], list[i]] = [list[i], list[i + 1]];
          }
        }
      }

      api.updateScene({ elements: list });
      const clean = getNonDeletedElements(list as unknown as Parameters<typeof getNonDeletedElements>[0]);
      lastVersionRef.current = getSceneVersion(clean);
      ydoc.getMap("board").set("elements", clean);
    },
    [readOnly, ydoc]
  );

  const handleSelectBoardFont = (font: PublicFontSpec): void => {
    const fontId = font.nativeBoardId ?? registerBoardGoogleFont(font.name);
    applyBoardStylePatch({ fontFamily: fontId });
    setStylePopover(null);
    if (font.isGoogle) {
      void loadGoogleFont(font.name).then(() => {
        apiRef.current?.refresh?.();
      });
    }
  };

  const showStyleBar =
    !readOnly &&
    !aiOpen &&
    (boardStyle.selectedCount > 0 ||
      (activeTool !== "selection" && activeTool !== "hand" && activeTool !== "eraser"));
  const showShapeControls =
    activeTool === "rectangle" ||
    activeTool === "diamond" ||
    activeTool === "ellipse" ||
    activeTool === "freedraw" ||
    boardStyle.hasSelectedShape;
  const showStrokeGeometry =
    showShapeControls || activeTool === "arrow" || activeTool === "line" || boardStyle.selectedCount > 0;
  const showTextControls = activeTool === "text" || boardStyle.hasSelectedText;
  const activeBoardFontName = getBoardFontNameById(boardStyle.fontFamily);

  return (
    <div className="ws-panel-inner ws-board-shell">
      <div className="ws-board-canvas-wrap" ref={wrapRef}>
        <canvas className="ws-board-dot-canvas" ref={dotCanvasRef} aria-hidden="true" />

        {/* Top Floating Dock — Houses Lock, Pan/Hand, Drawing Tools, Grid, and Clear */}
        <div className="ws-board-dock" role="toolbar" aria-label="Whiteboard tools">
          {!readOnly && (
            <>
              <button
                type="button"
                className={`ws-board-btn ${toolLocked ? "is-utility-active" : ""}`}
                onClick={toggleLock}
                title={toolLocked ? "Unlock active tool" : "Keep selected tool active"}
                aria-label="Lock active tool"
              >
                {toolLocked ? <LockIcon /> : <UnlockIcon />}
              </button>
              <span className="ws-tb-sep" aria-hidden="true" />
            </>
          )}

          {TOOL_BUTTONS.map(({ id, label, keyHint, Icon }) => {
            if (readOnly && id !== "hand" && id !== "selection") return null;
            return (
              <button
                key={id}
                type="button"
                className={`ws-board-btn ${activeTool === id ? "is-tool-active" : ""}`}
                onClick={() => selectTool(id)}
                title={`${label} (${keyHint})`}
                aria-label={label}
                aria-pressed={activeTool === id}
              >
                <Icon />
              </button>
            );
          })}

          <span className="ws-tb-sep" aria-hidden="true" />

          <button
            type="button"
            className={`ws-board-btn ${gridEnabled ? "is-utility-active" : ""}`}
            onClick={() => setGridEnabled((v) => !v)}
            title="Toggle canvas grid"
            aria-label="Toggle canvas grid"
            aria-pressed={gridEnabled}
          >
            <GridIcon />
            {gridEnabled && <span className="ws-active-dot" aria-hidden="true" />}
          </button>

          {!readOnly && (
            <>
              <span className="ws-tb-sep" aria-hidden="true" />
              <button
                type="button"
                className={`ws-board-btn ws-board-nebula-btn ${aiOpen || aiBusy ? "is-nebula-active" : ""}`}
                onClick={() => setAiOpen((v) => !v)}
                title="Ask Nebula AI to draw diagrams, flowcharts, mindmaps, or wireframes"
                aria-label="Nebula AI Draw"
                aria-expanded={aiOpen}
              >
                <SparklesIcon size={13} />
                <span>Nebula</span>
              </button>
              <button
                type="button"
                className={`ws-board-btn ${confirmClear ? "is-danger" : ""}`}
                onClick={handleClearCanvas}
                title={confirmClear ? "Click again to confirm clear" : "Clear board"}
                aria-label="Clear board"
              >
                <TrashIcon />
                {confirmClear && <span className="ws-confirm-tag">Clear?</span>}
              </button>
            </>
          )}
        </div>

        {/* Floating Nebula Spatial Drawing Prompt Bar */}
        {!readOnly && aiOpen && (
          <div className="ws-board-ai-bar" role="dialog" aria-label="Nebula AI Drawing">
            <form
              className="ws-board-ai-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runBoardNebulaDraw();
              }}
            >
              <span className="ws-board-ai-icon" aria-hidden="true">
                <SparklesIcon size={14} />
              </span>
              <input
                ref={aiInputRef}
                type="text"
                className="ws-board-ai-input"
                value={aiPrompt}
                disabled={aiBusy}
                placeholder="Ask Nebula to draw a flowchart, architecture, mindmap, or wireframe..."
                onChange={(e) => {
                  setAiPrompt(e.target.value);
                  if (aiError) setAiError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setAiOpen(false);
                  }
                }}
              />
              {elementCount > 0 && (
                <button
                  type="button"
                  className={`ws-board-ai-mode ${aiPlacement === "replace" ? "is-replace" : ""}`}
                  disabled={aiBusy}
                  onClick={() => setAiPlacement((p) => (p === "append" ? "replace" : "append"))}
                  title={
                    aiPlacement === "append"
                      ? "Adding beside existing board items (click to switch to Replace)"
                      : "Replacing board contents (click to switch to Add)"
                  }
                >
                  {aiPlacement === "append" ? "Add" : "Replace"}
                </button>
              )}
              {aiBusy ? (
                <button
                  type="button"
                  className="ws-board-ai-submit is-stop"
                  onClick={() => aiAbortRef.current?.abort()}
                >
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  className="ws-board-ai-submit"
                  disabled={!aiPrompt.trim()}
                >
                  Draw
                </button>
              )}
              <button
                type="button"
                className="ws-board-ai-close"
                onClick={() => {
                  if (aiBusy) aiAbortRef.current?.abort();
                  setAiOpen(false);
                }}
                aria-label="Close Nebula drawing bar"
              >
                <CloseIcon size={12} />
              </button>
            </form>

            {!aiBusy && (
              <div className="ws-board-ai-presets" aria-label="Quick diagram presets">
                {BOARD_AI_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="ws-board-ai-chip"
                    onClick={() => {
                      setAiPrompt(preset.prompt);
                      void runBoardNebulaDraw(preset.prompt);
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            {aiBusy && (
              <div className="ws-board-ai-status">
                <div className="ws-board-ai-status-head">
                  <NebulaOrbIndicator active={aiBusy} mode="working" size={18} label="Nebula designing board" />
                  <span>Nebula is designing your board layout...</span>
                </div>
                {aiThought && (
                  <ReasoningScroll
                    html={markdownToRichHtml(aiThought)}
                    streaming={aiBusy}
                  />
                )}
              </div>
            )}

            {aiError && <div className="ws-board-ai-error">{aiError}</div>}
          </div>
        )}

        {/* Recalibrated Orbit Horizontal Floating Style Bar (Replaces Boxy Excalidraw Sidebar) */}
        {showStyleBar && (
          <div
            ref={styleBarRef}
            className="ws-board-stylebar"
            role="toolbar"
            aria-label="Style and typography controls"
          >
            {/* Stroke Color Swatch Cluster */}
            <div className="ws-style-swatches" role="group" aria-label="Stroke color">
              {STROKE_SWATCHES.map((sw) => {
                const isActive = boardStyle.strokeColor.toLowerCase() === sw.hex;
                return (
                  <button
                    key={sw.hex}
                    type="button"
                    className={`ws-style-dot ${isActive ? "is-active" : ""}`}
                    style={{ background: sw.hex }}
                    title={`Color: ${sw.label}`}
                    aria-label={`Color ${sw.label}`}
                    aria-pressed={isActive}
                    onClick={() => applyBoardStylePatch({ strokeColor: sw.hex })}
                  />
                );
              })}
              <label
                className="ws-style-dot ws-style-dot-custom"
                title="Custom color"
                aria-label="Custom stroke color"
              >
                <input
                  type="color"
                  value={boardStyle.strokeColor.startsWith("#") ? boardStyle.strokeColor : "#2563eb"}
                  onChange={(e) => applyBoardStylePatch({ strokeColor: e.target.value })}
                />
              </label>
            </div>

            {showShapeControls && (
              <>
                <span className="ws-tb-sep" aria-hidden="true" />
                <div className="ws-tb-drop-wrap">
                  <button
                    type="button"
                    className={`ws-style-pill-btn ${stylePopover === "fill" ? "is-open" : ""}`}
                    onClick={() => setStylePopover((p) => (p === "fill" ? null : "fill"))}
                    title="Fill color and pattern"
                  >
                    <span
                      className="ws-style-fill-chip"
                      style={{
                        background:
                          boardStyle.backgroundColor === "transparent"
                            ? "transparent"
                            : boardStyle.backgroundColor,
                      }}
                    />
                    <span>Fill</span>
                  </button>
                  {stylePopover === "fill" && (
                    <div className="ws-tb-popover ws-style-popover" role="dialog" aria-label="Fill options">
                      <div className="ws-pop-label">FILL COLOR</div>
                      <div className="ws-style-swatches">
                        {FILL_SWATCHES.map((sw) => {
                          const isActive = boardStyle.backgroundColor.toLowerCase() === sw.hex;
                          return (
                            <button
                              key={sw.hex}
                              type="button"
                              className={`ws-style-dot ${sw.hex === "transparent" ? "is-none" : ""} ${isActive ? "is-active" : ""}`}
                              style={{ background: sw.hex === "transparent" ? undefined : sw.hex }}
                              title={sw.label}
                              onClick={() => applyBoardStylePatch({ backgroundColor: sw.hex })}
                            />
                          );
                        })}
                        <label className="ws-style-dot ws-style-dot-custom" title="Custom fill">
                          <input
                            type="color"
                            value={boardStyle.backgroundColor.startsWith("#") ? boardStyle.backgroundColor : "#eff6ff"}
                            onChange={(e) => applyBoardStylePatch({ backgroundColor: e.target.value })}
                          />
                        </label>
                      </div>
                      <div className="ws-pop-label">PATTERN</div>
                      <div className="ws-pop-seg">
                        {(
                          [
                            { id: "solid", label: "Solid" },
                            { id: "hachure", label: "Hatch" },
                            { id: "cross-hatch", label: "Cross" },
                          ] as const
                        ).map((pat) => (
                          <button
                            key={pat.id}
                            type="button"
                            className={`ws-pop-chip ${boardStyle.fillStyle === pat.id ? "is-active" : ""}`}
                            onClick={() => applyBoardStylePatch({ fillStyle: pat.id })}
                          >
                            {pat.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {showStrokeGeometry && !showTextControls && (
              <>
                <span className="ws-tb-sep" aria-hidden="true" />
                <div className="ws-tb-drop-wrap">
                  <button
                    type="button"
                    className={`ws-style-pill-btn ${stylePopover === "stroke" ? "is-open" : ""}`}
                    onClick={() => setStylePopover((p) => (p === "stroke" ? null : "stroke"))}
                    title="Stroke weight, dash style, and corners"
                  >
                    <span>Stroke</span>
                    <ChevronDownIcon size={10} />
                  </button>
                  {stylePopover === "stroke" && (
                    <div className="ws-tb-popover ws-style-popover" role="dialog" aria-label="Stroke style">
                      <div className="ws-pop-label">WEIGHT</div>
                      <div className="ws-pop-seg">
                        {(
                          [
                            { val: 1.5, label: "Thin" },
                            { val: 2.5, label: "Med" },
                            { val: 4, label: "Bold" },
                          ] as const
                        ).map((w) => (
                          <button
                            key={w.val}
                            type="button"
                            className={`ws-pop-chip ${Math.abs(boardStyle.strokeWidth - w.val) < 0.6 ? "is-active" : ""}`}
                            onClick={() => applyBoardStylePatch({ strokeWidth: w.val })}
                          >
                            {w.label}
                          </button>
                        ))}
                      </div>
                      <div className="ws-pop-label">LINE STYLE</div>
                      <div className="ws-pop-seg">
                        {(["solid", "dashed", "dotted"] as const).map((st) => (
                          <button
                            key={st}
                            type="button"
                            className={`ws-pop-chip ${boardStyle.strokeStyle === st ? "is-active" : ""}`}
                            onClick={() => applyBoardStylePatch({ strokeStyle: st })}
                          >
                            {st[0].toUpperCase() + st.slice(1)}
                          </button>
                        ))}
                      </div>
                      {showShapeControls && (
                        <>
                          <div className="ws-pop-label">CORNERS</div>
                          <div className="ws-pop-seg ws-pop-seg-2">
                            {(["sharp", "round"] as const).map((r) => (
                              <button
                                key={r}
                                type="button"
                                className={`ws-pop-chip ${boardStyle.roundness === r ? "is-active" : ""}`}
                                onClick={() => applyBoardStylePatch({ roundness: r })}
                              >
                                {r === "sharp" ? "Sharp" : "Rounded"}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}

            {showTextControls && (
              <>
                <span className="ws-tb-sep" aria-hidden="true" />
                <div className="ws-tb-drop-wrap">
                  <button
                    type="button"
                    className={`ws-style-pill-btn ws-style-font-btn ${stylePopover === "font" ? "is-open" : ""}`}
                    onClick={() => setStylePopover((p) => (p === "font" ? null : "font"))}
                    title="Choose Google Font for canvas text"
                  >
                    <span className="ws-style-font-name">{activeBoardFontName}</span>
                    <ChevronDownIcon size={10} />
                  </button>
                  {stylePopover === "font" && (
                    <FontPickerPopover
                      activeFontName={activeBoardFontName}
                      mode="board"
                      align="center"
                      onSelect={handleSelectBoardFont}
                    />
                  )}
                </div>

                <div className="ws-style-size-seg" role="group" aria-label="Font size">
                  {BOARD_FONT_SIZES.map((sz) => {
                    const active = Math.abs(boardStyle.fontSize - sz.px) <= 3;
                    return (
                      <button
                        key={sz.label}
                        type="button"
                        className={`ws-style-seg-btn ${active ? "is-active" : ""}`}
                        onClick={() => applyBoardStylePatch({ fontSize: sz.px })}
                        title={`${sz.px}px`}
                      >
                        {sz.label}
                      </button>
                    );
                  })}
                </div>

                <div className="ws-style-align-seg" role="group" aria-label="Text alignment">
                  {(
                    [
                      { id: "left", Icon: AlignLeftIcon, label: "Align left" },
                      { id: "center", Icon: AlignCenterIcon, label: "Align center" },
                      { id: "right", Icon: AlignRightIcon, label: "Align right" },
                    ] as const
                  ).map(({ id, Icon, label }) => (
                    <button
                      key={id}
                      type="button"
                      className={`ws-style-seg-btn ${boardStyle.textAlign === id ? "is-active" : ""}`}
                      onClick={() => applyBoardStylePatch({ textAlign: id })}
                      title={label}
                      aria-label={label}
                    >
                      <Icon size={12} />
                    </button>
                  ))}
                </div>
              </>
            )}

            <span className="ws-tb-sep" aria-hidden="true" />

            {/* Opacity Popover */}
            <div className="ws-tb-drop-wrap">
              <button
                type="button"
                className={`ws-style-pill-btn ${stylePopover === "opacity" ? "is-open" : ""}`}
                onClick={() => setStylePopover((p) => (p === "opacity" ? null : "opacity"))}
                title="Opacity"
              >
                <span>{boardStyle.opacity}%</span>
              </button>
              {stylePopover === "opacity" && (
                <div className="ws-tb-popover ws-style-popover ws-pop-right" role="dialog" aria-label="Opacity">
                  <div className="ws-pop-head-row">
                    <span className="ws-pop-label">OPACITY</span>
                    <span className="ws-pop-hint">{boardStyle.opacity}%</span>
                  </div>
                  <input
                    type="range"
                    className="ws-seek-slider"
                    style={{ "--pct": `${boardStyle.opacity}%` } as React.CSSProperties}
                    min={10}
                    max={100}
                    step={5}
                    value={boardStyle.opacity}
                    aria-label="Element opacity"
                    onChange={(e) => applyBoardStylePatch({ opacity: Number(e.target.value) })}
                  />
                </div>
              )}
            </div>

            {boardStyle.selectedCount > 0 && (
              <div className="ws-tb-drop-wrap">
                <button
                  type="button"
                  className={`ws-style-pill-btn ${stylePopover === "layers" ? "is-open" : ""}`}
                  onClick={() => setStylePopover((p) => (p === "layers" ? null : "layers"))}
                  title="Layer order"
                >
                  <span>Layer</span>
                  <ChevronDownIcon size={10} />
                </button>
                {stylePopover === "layers" && (
                  <div className="ws-tb-popover ws-style-popover ws-pop-right" role="menu" aria-label="Layer order">
                    <div className="ws-pop-label">ARRANGE LAYERS</div>
                    <button type="button" className="ws-pop-item" onClick={() => reorderSelectedLayer("front")}>
                      <span>Bring to front</span>
                    </button>
                    <button type="button" className="ws-pop-item" onClick={() => reorderSelectedLayer("forward")}>
                      <span>Bring forward</span>
                    </button>
                    <button type="button" className="ws-pop-item" onClick={() => reorderSelectedLayer("backward")}>
                      <span>Send backward</span>
                    </button>
                    <button type="button" className="ws-pop-item" onClick={() => reorderSelectedLayer("back")}>
                      <span>Send to back</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Bottom-Left Compact Undo / Redo Pill */}
        {!readOnly && (
          <div className="ws-board-pill ws-board-pill-bl" aria-label="Board history">
            <button
              type="button"
              className="ws-board-btn"
              disabled={!canUndo}
              onClick={() => undoMgrRef.current?.undo()}
              title="Undo board action"
              aria-label="Undo"
            >
              <UndoIcon size={14} />
            </button>
            <button
              type="button"
              className="ws-board-btn"
              disabled={!canRedo}
              onClick={() => undoMgrRef.current?.redo()}
              title="Redo board action"
              aria-label="Redo"
            >
              <RedoIcon size={14} />
            </button>
            <span className="ws-board-pill-meta">{elementCount}</span>
          </div>
        )}

        {/* Bottom-Right Compact Zoom & Fit Pill */}
        <div className="ws-board-pill ws-board-pill-br" aria-label="Canvas zoom controls">
          <button
            type="button"
            className="ws-board-btn"
            onClick={() => adjustZoom(-0.1)}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOutIcon />
          </button>
          <button
            type="button"
            className="ws-board-zoom-readout"
            onClick={resetZoom}
            title="Reset zoom to 100%"
          >
            <OdometerNumber value={zoomPct} suffix="%" />
          </button>
          <button
            type="button"
            className="ws-board-btn"
            onClick={() => adjustZoom(0.1)}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomInIcon />
          </button>
          <span className="ws-tb-sep" aria-hidden="true" />
          <button
            type="button"
            className="ws-board-btn ws-board-fit-btn"
            onClick={handleFitView}
            title="Fit diagram to view"
          >
            <FitIcon />
            <span>Fit</span>
          </button>
        </div>

        <Excalidraw
          excalidrawAPI={(api) => {
            apiRef.current = api as unknown as ExcalidrawApiLike;
          }}
          theme={theme}
          gridModeEnabled={gridEnabled}
          viewModeEnabled={readOnly}
          onChange={(elements, appState) =>
            handleChange(elements, appState as unknown as Record<string, unknown>)
          }
          onScrollChange={(_sx, _sy, zoom) => setZoomPct(Math.round(zoom.value * 100))}
          initialData={{
            appState: {
              viewBackgroundColor: "#ffffff",
              currentItemStrokeColor: "#1e1e1e",
              currentItemRoughness: 0,
              currentItemFontFamily: 2,
            },
          }}
          UIOptions={{
            canvasActions: {
              saveAsImage: false,
              loadScene: false,
              export: false,
              clearCanvas: !readOnly,
              toggleTheme: false,
            },
          }}
        />
      </div>
    </div>
  );
}
