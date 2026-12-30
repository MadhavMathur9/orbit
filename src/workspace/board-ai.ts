import * as Y from "yjs";
import { streamGeminiResponse } from "./gemini-client.ts";
import { recordRoomAiTurn, summarizeBoardForAi } from "./room-context.ts";

export type AiBoardTone = "neutral" | "cobalt" | "emerald" | "amber" | "rose" | "slate";

interface GraphNodeSpec {
  id: string;
  label: string;
  shape?: "rectangle" | "diamond" | "ellipse";
  tone?: AiBoardTone;
  group?: string;
}

interface GraphEdgeSpec {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

interface CanvasItemSpec {
  id?: string;
  type: "rectangle" | "ellipse" | "diamond" | "text" | "line" | "arrow";
  x: number;
  y: number;
  width?: number;
  height?: number;
  label?: string;
  text?: string;
  fontSize?: number;
  tone?: AiBoardTone;
  filled?: boolean;
  dashed?: boolean;
  fromId?: string;
  toId?: string;
  points?: Array<[number, number]>;
}

export interface BoardAiPlan {
  mode: "graph" | "canvas";
  title?: string;
  summary?: string;
  direction?: "LR" | "TB" | "RADIAL";
  nodes?: GraphNodeSpec[];
  edges?: GraphEdgeSpec[];
  elements?: CanvasItemSpec[];
}

export interface BoardAiDrawResult {
  elements: unknown[];
  title: string;
  summary: string;
  nodeCount: number;
  edgeCount: number;
  thought: string;
  thoughtMs?: number;
  mode: "graph" | "canvas";
}

interface TonePalette {
  stroke: string;
  fill: string;
  text: string;
}

// Excalidraw automatically inverts light-space colors cleanly in Dark Mode.
// Using crisp ink + soft pastel fills guarantees high contrast in BOTH Dark and Light themes.
const TONE_PALETTE: Record<AiBoardTone, TonePalette> = {
  neutral: { stroke: "#1e1e1e", fill: "#f8fafc", text: "#1e1e1e" },
  slate: { stroke: "#475569", fill: "#f1f5f9", text: "#1e293b" },
  cobalt: { stroke: "#2563eb", fill: "#eff6ff", text: "#1d4ed8" },
  emerald: { stroke: "#15803d", fill: "#dcfce7", text: "#166534" },
  amber: { stroke: "#b45309", fill: "#fef3c7", text: "#92400e" },
  rose: { stroke: "#be123c", fill: "#ffe4e6", text: "#9f1239" },
};

function getTone(raw?: string): TonePalette {
  if (raw && raw in TONE_PALETTE) {
    return TONE_PALETTE[raw as AiBoardTone];
  }
  return TONE_PALETTE.neutral;
}

/**
 * Detects whether a Room Chat prompt to @nebula is asking to draw / sketch / diagram
 * something onto the Spatial Board.
 */
export function isBoardDrawPrompt(rawPrompt: string): boolean {
  const clean = rawPrompt.trim();
  if (!clean) return false;
  // Direct leading draw verbs
  if (/^(draw|sketch|diagram|wireframe|flowchart|mind\s*map|whiteboard|illustrate|map\s+out)\b/i.test(clean)) {
    return true;
  }
  // Explicit board/canvas placement requests with an action verb (avoid questions like "what's on the board?")
  if (
    /\b(draw|sketch|create|make|build|generate|add|put|place|design|plot|visualize|turn|convert)\b/i.test(clean) &&
    /\b(on the (board|canvas|whiteboard)|to the (board|canvas|whiteboard)|flowchart|mind\s*map|wireframe|architecture diagram|system diagram|sequence diagram|er diagram|state diagram|org chart|kanban board|diagram)\b/i.test(
      clean
    )
  ) {
    return true;
  }
  return false;
}

function wrapLabel(text: string, maxCharsPerLine = 20): { text: string; lines: number; maxLen: number } {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return { text: "", lines: 1, maxLen: 0 };
  const words = clean.split(" ");
  const out: string[] = [];
  let cur = "";
  for (const word of words) {
    if (!cur) {
      cur = word;
    } else if (cur.length + 1 + word.length <= maxCharsPerLine) {
      cur += ` ${word}`;
    } else {
      out.push(cur);
      cur = word;
    }
  }
  if (cur) out.push(cur);
  const maxLen = out.reduce((m, l) => Math.max(m, l.length), 0);
  return { text: out.join("\n"), lines: out.length, maxLen };
}

function computeExistingBounds(existingElements: unknown[]): {
  hasElements: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const item of existingElements) {
    if (!item || typeof item !== "object") continue;
    const el = item as {
      isDeleted?: boolean;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
    };
    if (el.isDeleted) continue;
    const x = typeof el.x === "number" ? el.x : 0;
    const y = typeof el.y === "number" ? el.y : 0;
    const w = typeof el.width === "number" ? Math.abs(el.width) : 0;
    const h = typeof el.height === "number" ? Math.abs(el.height) : 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
    count += 1;
  }

  if (count === 0 || !Number.isFinite(minX)) {
    return { hasElements: false, minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return { hasElements: true, minX, minY, maxX, maxY };
}

function extractJsonObject(raw: string): BoardAiPlan {
  const trimmed = raw.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("Nebula did not return a valid drawing layout.");
  }
  const jsonText = candidate.slice(firstBrace, lastBrace + 1);
  const parsed = JSON.parse(jsonText) as Partial<BoardAiPlan>;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid drawing plan format.");
  }
  const mode: "graph" | "canvas" =
    parsed.mode === "canvas" || (Array.isArray(parsed.elements) && !Array.isArray(parsed.nodes))
      ? "canvas"
      : "graph";

  return {
    mode,
    title: typeof parsed.title === "string" ? parsed.title.trim() : undefined,
    summary: typeof parsed.summary === "string" ? parsed.summary.trim() : undefined,
    direction:
      parsed.direction === "TB" || parsed.direction === "RADIAL" || parsed.direction === "LR"
        ? parsed.direction
        : "LR",
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    elements: Array.isArray(parsed.elements) ? parsed.elements : [],
  };
}

interface ShapeBox {
  x: number;
  y: number;
  width: number;
  height: number;
  shape: "rectangle" | "diamond" | "ellipse";
}

function clipRayToShapeEdge(
  box: ShapeBox,
  dirX: number,
  dirY: number,
  pad = 8
): [number, number] {
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  const len = Math.hypot(dirX, dirY);
  if (len < 1e-4) return [cx, cy];
  const ux = dirX / len;
  const uy = dirY / len;
  const hw = box.width * 0.5;
  const hh = box.height * 0.5;

  let distToEdge: number;
  if (box.shape === "ellipse") {
    const denom = Math.hypot(ux / Math.max(1, hw), uy / Math.max(1, hh));
    distToEdge = denom > 1e-6 ? 1 / denom : Math.min(hw, hh);
  } else if (box.shape === "diamond") {
    const denom = Math.abs(ux) / Math.max(1, hw) + Math.abs(uy) / Math.max(1, hh);
    distToEdge = denom > 1e-6 ? 1 / denom : Math.min(hw, hh);
  } else {
    const tx = Math.abs(ux) > 1e-6 ? hw / Math.abs(ux) : Infinity;
    const ty = Math.abs(uy) > 1e-6 ? hh / Math.abs(uy) : Infinity;
    distToEdge = Math.min(tx, ty);
  }

  return [cx + ux * (distToEdge + pad), cy + uy * (distToEdge + pad)];
}

function computeBoundArrowPoints(src: ShapeBox, dst: ShapeBox): {
  x: number;
  y: number;
  points: Array<[number, number]>;
} {
  const vx = dst.x + dst.width * 0.5 - (src.x + src.width * 0.5);
  const vy = dst.y + dst.height * 0.5 - (src.y + src.height * 0.5);
  let [sx, sy] = clipRayToShapeEdge(src, vx, vy, 7);
  let [ex, ey] = clipRayToShapeEdge(dst, -vx, -vy, 9);

  // Guard against inverted vector if boxes are tightly spaced
  if ((ex - sx) * vx + (ey - sy) * vy <= 0) {
    [sx, sy] = clipRayToShapeEdge(src, vx, vy, 0);
    [ex, ey] = clipRayToShapeEdge(dst, -vx, -vy, 0);
  }

  return {
    x: Math.round(sx),
    y: Math.round(sy),
    points: [
      [0, 0],
      [Math.round(ex - sx), Math.round(ey - sy)],
    ],
  };
}

function buildGraphSkeletons(
  plan: BoardAiPlan,
  batchId: string,
  offsetX: number,
  offsetY: number
): { skeletons: Record<string, unknown>[]; nodeCount: number; edgeCount: number } {
  const rawNodes = (plan.nodes || []).filter((n) => n && typeof n.id === "string" && n.id.trim());
  if (rawNodes.length === 0) {
    throw new Error("Nebula returned an empty diagram.");
  }
  const rawEdges = (plan.edges || []).filter(
    (e) => e && typeof e.from === "string" && typeof e.to === "string"
  );

  const idMap = new Map<string, string>();
  const nodes = rawNodes.slice(0, 28).map((n, idx) => {
    const cleanKey = n.id.trim();
    const uid = `ai-${batchId}-n${idx}`;
    idMap.set(cleanKey, uid);
    const wrapped = wrapLabel(n.label || cleanKey, n.shape === "diamond" ? 15 : 21);
    const shape =
      n.shape === "diamond" || n.shape === "ellipse" || n.shape === "rectangle"
        ? n.shape
        : "rectangle";
    let width = Math.max(146, Math.min(240, wrapped.maxLen * 8.6 + 44));
    let height = Math.max(58, wrapped.lines * 21 + 30);
    if (shape === "diamond") {
      width = Math.max(150, width + 24);
      height = Math.max(92, height + 28);
    } else if (shape === "ellipse") {
      width = Math.max(152, width + 18);
      height = Math.max(66, height + 10);
    }
    return {
      key: cleanKey,
      uid,
      label: wrapped.text,
      shape,
      tone: getTone(n.tone),
      group: typeof n.group === "string" ? n.group.trim() : "",
      width,
      height,
      x: 0,
      y: 0,
      rank: 0,
    };
  });

  const nodeByKey = new Map(nodes.map((n) => [n.key, n]));
  const edges = rawEdges.filter((e) => nodeByKey.has(e.from.trim()) && nodeByKey.has(e.to.trim()));

  const titleOffsetY = plan.title ? 62 : 0;
  const dir = plan.direction || "LR";

  if (dir === "RADIAL") {
    // Mindmap radial placement: center root + inner ring + outer fan
    const outAdj = new Map<string, string[]>();
    const inDeg = new Map<string, number>();
    for (const n of nodes) {
      outAdj.set(n.key, []);
      inDeg.set(n.key, 0);
    }
    for (const e of edges) {
      outAdj.get(e.from.trim())?.push(e.to.trim());
      inDeg.set(e.to.trim(), (inDeg.get(e.to.trim()) || 0) + 1);
    }
    const root = nodes.find((n) => (inDeg.get(n.key) || 0) === 0) || nodes[0];
    const depthMap = new Map<string, number>([[root.key, 0]]);
    const parentMap = new Map<string, string>();
    const queue = [root.key];
    while (queue.length) {
      const cur = queue.shift()!;
      const curD = depthMap.get(cur) || 0;
      for (const nxt of outAdj.get(cur) || []) {
        if (!depthMap.has(nxt)) {
          depthMap.set(nxt, curD + 1);
          parentMap.set(nxt, cur);
          queue.push(nxt);
        }
      }
    }
    for (const n of nodes) {
      if (!depthMap.has(n.key)) {
        depthMap.set(n.key, 1);
        parentMap.set(n.key, root.key);
      }
    }

    const level1 = nodes.filter((n) => depthMap.get(n.key) === 1);
    const level2Plus = nodes.filter((n) => (depthMap.get(n.key) || 0) >= 2);
    const centerX = offsetX + 460;
    const centerY = offsetY + titleOffsetY + 320;
    root.x = centerX - root.width / 2;
    root.y = centerY - root.height / 2;

    const branchAngle = new Map<string, number>();
    const r1 = Math.max(230, 185 + level1.length * 14);
    level1.forEach((n, idx) => {
      const angle = (idx / Math.max(1, level1.length)) * Math.PI * 2 - Math.PI / 2;
      branchAngle.set(n.key, angle);
      n.x = centerX + Math.cos(angle) * r1 - n.width / 2;
      n.y = centerY + Math.sin(angle) * (r1 * 0.78) - n.height / 2;
    });

    // Group level 2+ nodes under their level-1 ancestor
    const childrenByParent = new Map<string, typeof nodes>();
    for (const n of level2Plus) {
      let anc = parentMap.get(n.key) || root.key;
      while (parentMap.has(anc) && depthMap.get(anc)! > 1) {
        anc = parentMap.get(anc)!;
      }
      const list = childrenByParent.get(anc) || [];
      list.push(n);
      childrenByParent.set(anc, list);
    }

    const sectorSpread = (Math.PI * 1.75) / Math.max(3, level1.length);
    for (const [ancKey, kids] of childrenByParent.entries()) {
      const baseAng = branchAngle.get(ancKey) ?? 0;
      const r2 = r1 + 220;
      kids.forEach((kid, idx) => {
        const frac = kids.length === 1 ? 0 : idx / (kids.length - 1) - 0.5;
        const ang = baseAng + frac * Math.min(1.05, sectorSpread);
        const depthExtra = Math.max(0, (depthMap.get(kid.key) || 2) - 2) * 165;
        kid.x = centerX + Math.cos(ang) * (r2 + depthExtra) - kid.width / 2;
        kid.y = centerY + Math.sin(ang) * ((r2 + depthExtra) * 0.8) - kid.height / 2;
      });
    }
  } else {
    // Topological longest-path rank assignment (LR or TB)
    const outAdj = new Map<string, string[]>();
    const inDeg = new Map<string, number>();
    for (const n of nodes) {
      outAdj.set(n.key, []);
      inDeg.set(n.key, 0);
    }
    for (const e of edges) {
      const u = e.from.trim();
      const v = e.to.trim();
      if (u === v) continue;
      outAdj.get(u)?.push(v);
      inDeg.set(v, (inDeg.get(v) || 0) + 1);
    }

    const rankMap = new Map<string, number>();
    const remainingIn = new Map(inDeg);
    const ready: string[] = nodes.filter((n) => (remainingIn.get(n.key) || 0) === 0).map((n) => n.key);
    if (ready.length === 0) ready.push(nodes[0].key);

    const visited = new Set<string>();
    while (ready.length > 0) {
      const cur = ready.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const curRank = rankMap.get(cur) || 0;
      for (const nxt of outAdj.get(cur) || []) {
        rankMap.set(nxt, Math.max(rankMap.get(nxt) || 0, curRank + 1));
        const nextIn = (remainingIn.get(nxt) || 1) - 1;
        remainingIn.set(nxt, nextIn);
        if (nextIn <= 0 && !visited.has(nxt)) {
          ready.push(nxt);
        }
      }
    }

    // Handle any remaining cycle or disconnected nodes deterministically
    let fallbackRank = 0;
    for (const n of nodes) {
      if (!rankMap.has(n.key)) {
        rankMap.set(n.key, fallbackRank);
        fallbackRank = (fallbackRank + 1) % Math.max(1, Math.ceil(nodes.length / 3));
      }
      n.rank = rankMap.get(n.key) || 0;
    }

    const layers = new Map<number, typeof nodes>();
    for (const n of nodes) {
      const list = layers.get(n.rank) || [];
      list.push(n);
      layers.set(n.rank, list);
    }

    const sortedRanks = Array.from(layers.keys()).sort((a, b) => a - b);
    const gapMain = dir === "LR" ? 72 : 68;
    const gapCross = dir === "LR" ? 42 : 44;

    if (dir === "LR") {
      // Compute each column's width & total height for centered alignment
      const colWidths = sortedRanks.map((r) =>
        (layers.get(r) || []).reduce((m, n) => Math.max(m, n.width), 160)
      );
      const colHeights = sortedRanks.map((r) => {
        const list = layers.get(r) || [];
        return list.reduce((sum, n) => sum + n.height, 0) + Math.max(0, list.length - 1) * gapCross;
      });
      const maxColH = Math.max(...colHeights, 120);

      let cursorX = offsetX;
      sortedRanks.forEach((rank, cIdx) => {
        const list = layers.get(rank) || [];
        const colW = colWidths[cIdx];
        let cursorY = offsetY + titleOffsetY + (maxColH - colHeights[cIdx]) * 0.5;
        for (const n of list) {
          n.x = cursorX + (colW - n.width) * 0.5;
          n.y = cursorY;
          cursorY += n.height + gapCross;
        }
        cursorX += colW + gapMain;
      });
    } else {
      // Top-to-bottom layout
      const rowHeights = sortedRanks.map((r) =>
        (layers.get(r) || []).reduce((m, n) => Math.max(m, n.height), 68)
      );
      const rowWidths = sortedRanks.map((r) => {
        const list = layers.get(r) || [];
        return list.reduce((sum, n) => sum + n.width, 0) + Math.max(0, list.length - 1) * gapCross;
      });
      const maxRowW = Math.max(...rowWidths, 240);

      let cursorY = offsetY + titleOffsetY;
      sortedRanks.forEach((rank, rIdx) => {
        const list = layers.get(rank) || [];
        const rowH = rowHeights[rIdx];
        let cursorX = offsetX + (maxRowW - rowWidths[rIdx]) * 0.5;
        for (const n of list) {
          n.x = cursorX;
          n.y = cursorY + (rowH - n.height) * 0.5;
          cursorX += n.width + gapCross;
        }
        cursorY += rowH + gapMain;
      });
    }
  }

  const skeletons: Record<string, unknown>[] = [];

  // Optional clean title label above the diagram
  if (plan.title) {
    const minNodeX = nodes.reduce((m, n) => Math.min(m, n.x), offsetX);
    const minNodeY = nodes.reduce((m, n) => Math.min(m, n.y), offsetY + titleOffsetY);
    skeletons.push({
      id: `ai-${batchId}-title`,
      type: "text",
      x: minNodeX,
      y: minNodeY - 52,
      text: plan.title,
      fontSize: 22,
      fontFamily: 2,
      strokeColor: "#1e1e1e",
    });
  }

  // Optional group backdrop containers (rendered behind nodes)
  const groupBuckets = new Map<string, typeof nodes>();
  for (const n of nodes) {
    if (!n.group) continue;
    const list = groupBuckets.get(n.group) || [];
    list.push(n);
    groupBuckets.set(n.group, list);
  }
  let gIdx = 0;
  for (const [groupName, members] of groupBuckets.entries()) {
    if (members.length < 2) continue;
    const padX = 24;
    const padTop = 36;
    const padBot = 22;
    const gx0 = Math.min(...members.map((m) => m.x)) - padX;
    const gy0 = Math.min(...members.map((m) => m.y)) - padTop;
    const gx1 = Math.max(...members.map((m) => m.x + m.width)) + padX;
    const gy1 = Math.max(...members.map((m) => m.y + m.height)) + padBot;
    skeletons.push({
      id: `ai-${batchId}-grp-${gIdx}`,
      type: "rectangle",
      x: gx0,
      y: gy0,
      width: gx1 - gx0,
      height: gy1 - gy0,
      strokeColor: "#94a3b8",
      backgroundColor: "transparent",
      strokeWidth: 1.25,
      strokeStyle: "dashed",
      roughness: 0,
      roundness: { type: 3 },
    });
    skeletons.push({
      id: `ai-${batchId}-grplbl-${gIdx}`,
      type: "text",
      x: gx0 + 12,
      y: gy0 + 8,
      text: groupName.toUpperCase(),
      fontSize: 12,
      fontFamily: 2,
      strokeColor: "#64748b",
    });
    gIdx += 1;
  }

  // Shape nodes
  for (const n of nodes) {
    skeletons.push({
      id: n.uid,
      type: n.shape,
      x: Math.round(n.x),
      y: Math.round(n.y),
      width: Math.round(n.width),
      height: Math.round(n.height),
      strokeColor: n.tone.stroke,
      backgroundColor: n.tone.fill,
      fillStyle: "solid",
      strokeWidth: 1.75,
      roughness: 0,
      roundness: n.shape === "rectangle" ? { type: 3 } : undefined,
      label: {
        text: n.label,
        strokeColor: n.tone.text,
        fontSize: 15,
        fontFamily: 2,
      },
    });
  }

  // Bound arrows clipped cleanly to shape perimeters with explicit points (zero center overlap or vertical skew)
  edges.forEach((e, idx) => {
    const src = nodeByKey.get(e.from.trim());
    const dst = nodeByKey.get(e.to.trim());
    if (!src || !dst) return;
    const geom = computeBoundArrowPoints(src, dst);

    const arrowSkel: Record<string, unknown> = {
      id: `ai-${batchId}-e${idx}`,
      type: "arrow",
      x: geom.x,
      y: geom.y,
      points: geom.points,
      strokeColor: "#475569",
      strokeWidth: 1.75,
      strokeStyle: e.dashed ? "dashed" : "solid",
      roughness: 0,
      endArrowhead: "arrow",
      start: { id: src.uid },
      end: { id: dst.uid },
    };

    const edgeLabel = typeof e.label === "string" ? e.label.trim() : "";
    if (edgeLabel) {
      arrowSkel.label = {
        text: edgeLabel.slice(0, 26),
        strokeColor: "#334155",
        fontSize: 12,
        fontFamily: 2,
      };
    }

    skeletons.push(arrowSkel);
  });

  return { skeletons, nodeCount: nodes.length, edgeCount: edges.length };
}

function buildCanvasSkeletons(
  plan: BoardAiPlan,
  batchId: string,
  offsetX: number,
  offsetY: number
): { skeletons: Record<string, unknown>[]; nodeCount: number; edgeCount: number } {
  const rawItems = (plan.elements || []).filter((el) => el && typeof el.type === "string");
  if (rawItems.length === 0) {
    throw new Error("Nebula returned no canvas elements.");
  }

  const items = rawItems.slice(0, 48);
  const idMap = new Map<string, string>();
  const boxByUid = new Map<string, ShapeBox>();
  items.forEach((it, idx) => {
    const uid = `ai-${batchId}-c${idx}`;
    if (it.id) idMap.set(String(it.id), uid);
  });

  let minX = Infinity;
  let minY = Infinity;
  for (const it of items) {
    if (typeof it.x === "number") minX = Math.min(minX, it.x);
    if (typeof it.y === "number") minY = Math.min(minY, it.y);
  }
  const baseShiftX = Number.isFinite(minX) ? offsetX - minX : offsetX;
  const baseShiftY = Number.isFinite(minY) ? offsetY + (plan.title ? 54 : 0) - minY : offsetY;

  // Pre-register shape boxes so bound arrows in canvas mode clip cleanly to shape edges
  items.forEach((it, idx) => {
    if (it.type === "rectangle" || it.type === "ellipse" || it.type === "diamond") {
      const uid = `ai-${batchId}-c${idx}`;
      const x = Math.round((typeof it.x === "number" ? it.x : 0) + baseShiftX);
      const y = Math.round((typeof it.y === "number" ? it.y : 0) + baseShiftY);
      const width = Math.max(44, Math.min(920, Math.round(Number(it.width) || 160)));
      const height = Math.max(32, Math.min(680, Math.round(Number(it.height) || 64)));
      boxByUid.set(uid, { x, y, width, height, shape: it.type });
    }
  });

  const skeletons: Record<string, unknown>[] = [];
  if (plan.title) {
    skeletons.push({
      id: `ai-${batchId}-title`,
      type: "text",
      x: Math.round(offsetX),
      y: Math.round(offsetY),
      text: plan.title,
      fontSize: 22,
      fontFamily: 2,
      strokeColor: "#1e1e1e",
    });
  }

  let shapeCount = 0;
  let edgeCount = 0;

  items.forEach((it, idx) => {
    const uid = `ai-${batchId}-c${idx}`;
    const tone = getTone(it.tone);
    const x = Math.round((typeof it.x === "number" ? it.x : 0) + baseShiftX);
    const y = Math.round((typeof it.y === "number" ? it.y : 0) + baseShiftY);

    if (it.type === "text") {
      const txt = String(it.text || it.label || "").trim();
      if (!txt) return;
      skeletons.push({
        id: uid,
        type: "text",
        x,
        y,
        text: txt,
        fontSize: Math.max(12, Math.min(36, Number(it.fontSize) || 15)),
        fontFamily: 2,
        strokeColor: tone.text,
      });
      shapeCount += 1;
      return;
    }

    if (it.type === "arrow" || it.type === "line") {
      const fromUid = it.fromId ? idMap.get(String(it.fromId)) : undefined;
      const toUid = it.toId ? idMap.get(String(it.toId)) : undefined;
      const srcBox = fromUid ? boxByUid.get(fromUid) : undefined;
      const dstBox = toUid ? boxByUid.get(toUid) : undefined;

      const skel: Record<string, unknown> = {
        id: uid,
        type: it.type,
        x,
        y,
        strokeColor: tone.stroke === "#1e1e1e" ? "#475569" : tone.stroke,
        strokeWidth: 1.75,
        strokeStyle: it.dashed ? "dashed" : "solid",
        roughness: 0,
      };
      if (it.type === "arrow") skel.endArrowhead = "arrow";
      if (fromUid && toUid && srcBox && dstBox) {
        const geom = computeBoundArrowPoints(srcBox, dstBox);
        skel.x = geom.x;
        skel.y = geom.y;
        skel.points = geom.points;
        skel.start = { id: fromUid };
        skel.end = { id: toUid };
      } else if (Array.isArray(it.points) && it.points.length >= 2) {
        skel.points = it.points.map((pt) => [Number(pt[0]) || 0, Number(pt[1]) || 0]);
      } else {
        const w = Math.round(typeof it.width === "number" ? it.width : 120);
        const h = Math.round(typeof it.height === "number" ? it.height : 0);
        skel.points = [
          [0, 0],
          [w, h],
        ];
      }
      const lbl = String(it.label || it.text || "").trim();
      if (lbl && it.type === "arrow") {
        skel.label = {
          text: lbl.slice(0, 26),
          strokeColor: tone.text,
          fontSize: 12,
          fontFamily: 2,
        };
      }
      skeletons.push(skel);
      edgeCount += 1;
      return;
    }

    // rectangle | ellipse | diamond
    const shapeType =
      it.type === "ellipse" || it.type === "diamond" ? it.type : "rectangle";
    const w = Math.max(44, Math.min(920, Math.round(Number(it.width) || 160)));
    const h = Math.max(32, Math.min(680, Math.round(Number(it.height) || 64)));
    const skel: Record<string, unknown> = {
      id: uid,
      type: shapeType,
      x,
      y,
      width: w,
      height: h,
      strokeColor: tone.stroke,
      backgroundColor: it.filled === false ? "transparent" : tone.fill,
      fillStyle: "solid",
      strokeWidth: 1.75,
      strokeStyle: it.dashed ? "dashed" : "solid",
      roughness: 0,
      roundness: shapeType === "rectangle" ? { type: 3 } : undefined,
    };
    const lbl = String(it.label || it.text || "").trim();
    if (lbl) {
      skel.label = {
        text: wrapLabel(lbl, Math.max(12, Math.floor(w / 9))).text,
        strokeColor: tone.text,
        fontSize: Math.max(12, Math.min(24, Number(it.fontSize) || 14)),
        fontFamily: 2,
      };
    }
    skeletons.push(skel);
    shapeCount += 1;
  });

  return { skeletons, nodeCount: shapeCount, edgeCount };
}

export async function compileBoardPlanToExcalidraw(
  plan: BoardAiPlan,
  existingElements: unknown[],
  placement: "append" | "replace"
): Promise<{ elements: unknown[]; nodeCount: number; edgeCount: number }> {
  const batchId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const bounds = placement === "append" ? computeExistingBounds(existingElements) : { hasElements: false, minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const offsetX = bounds.hasElements ? Math.round(bounds.maxX + 120) : 80;
  const offsetY = bounds.hasElements ? Math.round(bounds.minY) : 80;

  const built =
    plan.mode === "canvas"
      ? buildCanvasSkeletons(plan, batchId, offsetX, offsetY)
      : buildGraphSkeletons(plan, batchId, offsetX, offsetY);

  const { convertToExcalidrawElements } = await import("@excalidraw/excalidraw");
  const converted = convertToExcalidrawElements(
    built.skeletons as Parameters<typeof convertToExcalidrawElements>[0],
    { regenerateIds: false }
  );

  return {
    elements: converted,
    nodeCount: built.nodeCount,
    edgeCount: built.edgeCount,
  };
}

function buildBoardDrawSystemInstruction(opts: {
  planetTitle: string;
  docText?: string;
  existingElements?: unknown[];
}): string {
  const boardDigest = summarizeBoardForAi(opts.existingElements);
  const docSnippet = (opts.docText || "").trim().slice(0, 1800);

  return [
    `You are Nebula, ORBIT's spatial whiteboard designer inside Planet "${opts.planetTitle || "Orbit Planet"}".`,
    "Your job is to convert the user's request into a crisp, clean, non-overlapping whiteboard diagram or wireframe JSON.",
    "Return ONLY a single valid JSON object. Do NOT output markdown prose outside the JSON.",
    "",
    "CHOOSE THE BEST MODE:",
    '1) "mode": "graph" — PREFERRED for flowcharts, system architectures, pipelines, mindmaps, decision trees, org charts, ERDs, timelines, and user journeys.',
    "   Client auto-layout computes exact non-overlapping coordinates for you!",
    '   Schema: { "mode": "graph", "title": "Short Title", "summary": "1 sentence summary", "direction": "LR" | "TB" | "RADIAL", "nodes": [{ "id": "n1", "label": "Short Label", "shape": "rectangle" | "diamond" | "ellipse", "tone": "neutral" | "cobalt" | "emerald" | "amber" | "rose" | "slate", "group": "Optional Group Name" }], "edges": [{ "from": "n1", "to": "n2", "label": "optional short verb", "dashed": false }] }',
    '   Rules for "graph": Use "RADIAL" for mindmaps/brainstorms, "TB" for hierarchies/decision trees, "LR" for pipelines/architectures. Keep node labels concise (2-5 words). Use 5-14 nodes. Use "diamond" for decisions, "ellipse" for start/end or central mindmap topic, "cobalt" for primary/active highlights, "emerald" for success/outputs, "amber" for checks/warnings, "rose" for errors/alerts.',
    "",
    '2) "mode": "canvas" — Use ONLY for UI wireframes, mobile/web app mockups, Kanban/sticky-note boards, 2x2 matrices, pricing cards, or simple geometric sketches where exact spatial layout matters.',
    '   Schema: { "mode": "canvas", "title": "Short Title", "summary": "1 sentence summary", "elements": [{ "id": "e1", "type": "rectangle" | "ellipse" | "diamond" | "text" | "line" | "arrow", "x": 0, "y": 0, "width": 240, "height": 60, "label": "Optional inner text", "text": "For text type", "fontSize": 15, "tone": "neutral" | "cobalt" | "emerald" | "amber" | "rose" | "slate", "filled": true, "dashed": false, "fromId": "optional", "toId": "optional" }] }',
    '   Rules for "canvas": Lay out cleanly inside x: 0..860, y: 0..560 with generous 16-24px padding and ZERO overlapping text. Put outer frame containers FIRST in the array so inner controls render on top. Use filled: false for outer wireframe frames.',
    "",
    boardDigest.summary ? `EXISTING BOARD CONTEXT:\n${boardDigest.summary}` : "EXISTING BOARD: Currently empty.",
    docSnippet ? `PLANET DOCUMENT EXCERPT (use if user asks to visualize the doc):\n${docSnippet}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function generateBoardDrawing(opts: {
  prompt: string;
  ydoc: Y.Doc;
  planetTitle: string;
  existingElements: unknown[];
  docText?: string;
  placement?: "append" | "replace";
  signal?: AbortSignal;
  onThought?: (delta: string, fullThought: string) => void;
}): Promise<BoardAiDrawResult> {
  const placement = opts.placement || "append";
  const systemInstruction = buildBoardDrawSystemInstruction({
    planetTitle: opts.planetTitle,
    docText: opts.docText,
    existingElements: opts.existingElements,
  });

  let thoughtStartedAt: number | null = null;
  let thoughtMs: number | undefined;
  let latestThought = "";

  const res = await streamGeminiResponse({
    prompt: opts.prompt,
    systemInstruction,
    signal: opts.signal,
    onThought: (delta, full) => {
      if (thoughtStartedAt === null) thoughtStartedAt = performance.now();
      latestThought = full;
      opts.onThought?.(delta, full);
    },
    onDelta: () => {
      if (thoughtStartedAt !== null && thoughtMs === undefined) {
        thoughtMs = Math.max(200, Math.round(performance.now() - thoughtStartedAt));
      }
    },
  });

  if (thoughtStartedAt !== null && thoughtMs === undefined) {
    thoughtMs = Math.max(200, Math.round(performance.now() - thoughtStartedAt));
  }

  const plan = extractJsonObject(res.text);
  const compiled = await compileBoardPlanToExcalidraw(plan, opts.existingElements, placement);
  const title = plan.title || "Nebula Diagram";
  const summary =
    plan.summary ||
    (plan.mode === "graph"
      ? `Drew "${title}" (${compiled.nodeCount} nodes, ${compiled.edgeCount} connections).`
      : `Sketched "${title}" (${compiled.nodeCount} elements).`);

  recordRoomAiTurn(opts.ydoc, {
    userPrompt: `[Board Draw] ${opts.prompt}`,
    aiReply: summary,
    source: "chat",
    interactionId: res.interactionId,
  });

  return {
    elements: compiled.elements,
    title,
    summary,
    nodeCount: compiled.nodeCount,
    edgeCount: compiled.edgeCount,
    thought: res.thought || latestThought,
    thoughtMs,
    mode: plan.mode,
  };
}
