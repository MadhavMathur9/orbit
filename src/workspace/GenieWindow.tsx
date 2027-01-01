import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

interface LocalRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface ColEdge {
  top: number;
  bottom: number;
  x: number;
}

export interface GenieWindowProps {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  align?: "top" | "bottom";
  duration?: number;
  slices?: number;
  className?: string;
  role?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}

const clamp = (x: number): number => Math.min(Math.max(x, 0), 1);
const smooth = (x: number): number => x * x * (3 - 2 * x);

/**
 * Horizontal transpose of Framer's GenieWindow slice warp math:
 * At progress t in [0, 1] (0 = fully open, 1 = poured inside the left-rail button),
 * first the top & bottom edges bend into a curved funnel toward the anchor button,
 * then the window slides leftward down the funnel into the button.
 */
function colAtLeft(x: number, t: number, w: number, h: number, to: LocalRect): ColEdge {
  const bend = smooth(clamp(t / 0.45));
  const slide = clamp((t - 0.2) / 0.8) ** 2;
  const mouth = (to.left + to.right) / 2;
  const span = Math.max(1, w - mouth);
  const out = Math.max(x - slide * span, mouth);
  const pinch = bend * smooth(clamp((w - out) / span));
  return {
    top: to.top * pinch,
    bottom: h + (to.bottom - h) * pinch,
    x: out,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Snapshots a live DOM element into a lightweight static visual clone:
 * - Prunes off-screen scrolled children below the fold (and collapses off-screen above-fold items into spacers)
 * - Strips decorative loading overlays (.ws-dot-field-grid) & media tags so clones stay ultra-lightweight
 * - Preserves <input>, <textarea>, <select> live values and checked states
 * - Preserves scrollTop of scrolled descendants via a temporary attribute
 * - Strips id attributes, tabIndex, and root box-shadow (shadow is drawn by Framer's blurred silhouette)
 */
function buildVisualTemplate(source: HTMLElement, width: number, height: number): HTMLElement {
  const panelRect = source.getBoundingClientRect();
  const scrolledOrig: HTMLElement[] = [];
  const taggedOrig: HTMLElement[] = [];

  const allOrig = source.querySelectorAll<HTMLElement>("*");
  for (let i = 0; i < allOrig.length; i++) {
    const el = allOrig[i];
    if (el.scrollTop > 0) {
      el.setAttribute("data-genie-st", String(el.scrollTop));
      scrolledOrig.push(el);
    }
    if (el instanceof HTMLImageElement) {
      if (!el.complete || el.naturalWidth === 0) {
        el.setAttribute("data-genie-drop", "remove");
        taggedOrig.push(el);
      }
      continue;
    }
    if (el !== source && el.children.length >= 4 && panelRect.height > 20) {
      const kids = el.children;
      for (let k = 0; k < kids.length; k++) {
        const child = kids[k] as HTMLElement;
        if (child.hasAttribute("data-genie-drop") || !child.getBoundingClientRect) continue;
        const kRect = child.getBoundingClientRect();
        if (kRect.top > panelRect.bottom + 8 || kRect.left > panelRect.right + 8) {
          child.setAttribute("data-genie-drop", "remove");
          taggedOrig.push(child);
        } else if (kRect.bottom < panelRect.top - 8) {
          child.setAttribute("data-genie-drop", String(Math.round(kRect.height)));
          taggedOrig.push(child);
        }
      }
    }
  }
  if (source.scrollTop > 0) {
    source.setAttribute("data-genie-st", String(source.scrollTop));
    scrolledOrig.push(source);
  }

  const clone = source.cloneNode(true) as HTMLElement;

  for (let i = 0; i < scrolledOrig.length; i++) {
    scrolledOrig[i].removeAttribute("data-genie-st");
  }
  for (let i = 0; i < taggedOrig.length; i++) {
    taggedOrig[i].removeAttribute("data-genie-drop");
  }

  // Sync live form values onto cloned inputs/textareas/selects BEFORE pruning
  const origFields = source.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input, textarea, select"
  );
  const cloneFields = clone.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    "input, textarea, select"
  );
  for (let i = 0; i < origFields.length && i < cloneFields.length; i++) {
    const o = origFields[i];
    const c = cloneFields[i];
    if (o instanceof HTMLInputElement && c instanceof HTMLInputElement) {
      c.value = o.value;
      c.defaultValue = o.value;
      if (o.type === "checkbox" || o.type === "radio") {
        c.checked = o.checked;
        c.defaultChecked = o.checked;
      }
    } else if (o instanceof HTMLTextAreaElement && c instanceof HTMLTextAreaElement) {
      c.value = o.value;
      c.textContent = o.value;
    } else if (o instanceof HTMLSelectElement && c instanceof HTMLSelectElement) {
      c.selectedIndex = o.selectedIndex;
    }
  }

  // Prune off-screen list items & broken/unloaded images from clone
  const dropNodes = clone.querySelectorAll<HTMLElement>("[data-genie-drop]");
  for (let i = 0; i < dropNodes.length; i++) {
    const el = dropNodes[i];
    const mode = el.getAttribute("data-genie-drop");
    if (mode === "remove") {
      el.remove();
    } else {
      const h = Number(mode) || 0;
      if (h > 0) {
        const spacer = document.createElement("div");
        spacer.style.height = `${h}px`;
        spacer.style.flexShrink = "0";
        el.replaceWith(spacer);
      } else {
        el.remove();
      }
    }
  }

  // Strip heavy decorative dot-field loading overlays & live media elements from slices
  const heavyNodes = clone.querySelectorAll(".ws-dot-field-grid, audio, video, iframe");
  for (let i = 0; i < heavyNodes.length; i++) {
    heavyNodes[i].remove();
  }

  // Keep already-loaded cached cover art immediately visible with async decoding (zero sync decode stall)
  const imgs = clone.querySelectorAll<HTMLImageElement>("img");
  for (let i = 0; i < imgs.length; i++) {
    imgs[i].style.opacity = "1";
    imgs[i].decoding = "async";
  }

  clone.removeAttribute("id");
  const descendants = clone.querySelectorAll<HTMLElement>("*");
  for (let i = 0; i < descendants.length; i++) {
    const el = descendants[i];
    if (el.hasAttribute("id")) el.removeAttribute("id");
    el.setAttribute("tabindex", "-1");
  }

  clone.style.position = "relative";
  clone.style.inset = "auto";
  clone.style.margin = "0";
  clone.style.width = `${width}px`;
  clone.style.height = `${height}px`;
  clone.style.maxHeight = `${height}px`;
  clone.style.boxShadow = "none";
  clone.style.pointerEvents = "none";

  return clone;
}

function applyClonedScrollTops(root: HTMLElement): void {
  const stRoot = root.getAttribute("data-genie-st");
  if (stRoot) {
    root.scrollTop = Number(stRoot) || 0;
    root.removeAttribute("data-genie-st");
  }
  const nodes = root.querySelectorAll<HTMLElement>("[data-genie-st]");
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    el.scrollTop = Number(el.getAttribute("data-genie-st")) || 0;
    el.removeAttribute("data-genie-st");
  }
}

function computeAnchoredPosition(
  anchorRect: DOMRect,
  width: number,
  height: number,
  align: "top" | "bottom"
): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const marginTop = 60;
  const marginBottom = 12;

  const left = Math.max(8, Math.min(anchorRect.right + 10, vw - width - 8));
  let top: number;
  if (align === "bottom") {
    const idealBottom = Math.min(vh - marginBottom, Math.max(anchorRect.bottom, marginTop + height));
    top = Math.max(marginTop, idealBottom - height);
  } else {
    top = Math.max(marginTop, Math.min(anchorRect.top, vh - height - marginBottom));
  }
  return { left: Math.round(left), top: Math.round(top) };
}

export function GenieWindow({
  open,
  anchorRef,
  align = "top",
  duration = 0.46,
  slices = 32,
  className = "",
  role = "dialog",
  ariaLabel,
  children,
}: GenieWindowProps) {
  const [mounted, setMounted] = useState(open);
  const [settled, setSettled] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const warpRef = useRef<HTMLDivElement | null>(null);
  const shadeRef = useRef<HTMLDivElement | null>(null);

  const rafRef = useRef<number>(0);
  const tRef = useRef<number>(open ? 0 : 1);
  const prevOpenRef = useRef<boolean>(false);
  const posRef = useRef<{ left: number; top: number }>({ left: 62, top: 64 });

  // Ensure panel mounts immediately when open flips true
  if (open && !mounted) {
    setMounted(true);
    setSettled(false);
  }

  // Reposition on viewport resize while open & settled
  useEffect(() => {
    if (!mounted || !settled) return;
    const onResize = (): void => {
      const host = hostRef.current;
      const anchor = anchorRef.current;
      if (!host || !anchor) return;
      const w = host.offsetWidth;
      const h = host.offsetHeight;
      if (w <= 0 || h <= 0) return;
      const next = computeAnchoredPosition(anchor.getBoundingClientRect(), w, h, align);
      posRef.current = next;
      host.style.left = `${next.left}px`;
      host.style.top = `${next.top}px`;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [mounted, settled, anchorRef, align]);

  useLayoutEffect(() => {
    if (!mounted) {
      prevOpenRef.current = false;
      tRef.current = 1;
      return;
    }

    const host = hostRef.current;
    const anchor = anchorRef.current;
    const overlay = overlayRef.current;
    const warp = warpRef.current;
    const shade = shadeRef.current;

    if (!host || !anchor || !overlay || !warp || !shade) {
      if (!open) setMounted(false);
      return;
    }

    const anchorRect = anchor.getBoundingClientRect();
    const w = host.offsetWidth;
    const h = host.offsetHeight;

    if (w <= 2 || h <= 2 || prefersReducedMotion()) {
      cancelAnimationFrame(rafRef.current);
      warp.replaceChildren();
      overlay.style.display = "none";
      if (open) {
        const pos = computeAnchoredPosition(anchorRect, Math.max(w, 220), Math.max(h, 80), align);
        posRef.current = pos;
        host.style.left = `${pos.left}px`;
        host.style.top = `${pos.top}px`;
        host.style.visibility = "visible";
        host.style.pointerEvents = "auto";
        tRef.current = 0;
        prevOpenRef.current = true;
        setSettled(true);
      } else {
        tRef.current = 1;
        prevOpenRef.current = false;
        setSettled(false);
        setMounted(false);
      }
      return;
    }

    // If open didn't change and we are already settled open, do nothing
    if (open && prevOpenRef.current && tRef.current === 0) {
      return;
    }
    prevOpenRef.current = open;

    cancelAnimationFrame(rafRef.current);

    // Compute exact clamped resting position
    const pos = open
      ? computeAnchoredPosition(anchorRect, w, h, align)
      : posRef.current;
    posRef.current = pos;
    host.style.left = `${pos.left}px`;
    host.style.top = `${pos.top}px`;

    const wx = pos.left;
    const wy = pos.top;

    // Tightly bound the warp overlay to (anchorRect ∪ panelRect) + 28px padding
    // so blur & clip-path operate on a compact ~450x600 surface instead of full 1920x1080
    const pad = 28;
    const boxLeft = Math.max(0, Math.floor(Math.min(anchorRect.left, wx) - pad));
    const boxTop = Math.max(0, Math.floor(Math.min(anchorRect.top, wy) - pad));
    const boxRight = Math.min(window.innerWidth, Math.ceil(Math.max(anchorRect.right, wx + w) + pad));
    const boxBottom = Math.min(window.innerHeight, Math.ceil(Math.max(anchorRect.bottom, wy + h) + pad));
    const ox = wx - boxLeft;
    const oy = wy - boxTop;

    overlay.style.left = `${boxLeft}px`;
    overlay.style.top = `${boxTop}px`;
    overlay.style.width = `${Math.max(1, boxRight - boxLeft)}px`;
    overlay.style.height = `${Math.max(1, boxBottom - boxTop)}px`;

    // Anchor rect in popup's local coordinate space (to.left/right < 0 for left rail)
    const localTo: LocalRect = {
      left: anchorRect.left - wx,
      right: anchorRect.right - wx,
      top: anchorRect.top - wy,
      bottom: anchorRect.bottom - wy,
    };

    // Build lightweight visual clone snapshot from live DOM ONCE, then populate vertical slices
    const panelChild = (host.firstElementChild as HTMLElement | null) || host;
    const template = buildVisualTemplate(panelChild, w, h);

    // Adaptive slice count: 16 slices for dense media panels (like Music), 24 for lightweight flyouts
    const templateNodes = template.querySelectorAll("*").length;
    const adaptiveCap = templateNodes > 80 ? 16 : 24;
    const sliceCount = Math.max(12, Math.min(adaptiveCap, slices));
    const step = w / sliceCount;
    const sliceEls: HTMLDivElement[] = new Array(sliceCount);
    const frag = document.createDocumentFragment();

    for (let n = 0; n < sliceCount; n++) {
      const leftBase = Math.floor((n / sliceCount) * w);
      const sliceW = Math.ceil(w / sliceCount) + 1;

      const slice = document.createElement("div");
      slice.style.position = "absolute";
      slice.style.left = `${ox + leftBase}px`;
      slice.style.top = `${oy}px`;
      slice.style.width = `${sliceW}px`;
      slice.style.height = `${h}px`;
      slice.style.overflow = "hidden";
      slice.style.contain = "layout style";
      slice.style.transformOrigin = "0 0";
      slice.style.willChange = "transform";

      const inner = document.createElement("div");
      inner.style.position = "absolute";
      inner.style.left = `${-leftBase}px`;
      inner.style.top = "0px";
      inner.style.width = `${w}px`;
      inner.style.height = `${h}px`;

      const copy = n === 0 ? template : (template.cloneNode(true) as HTMLElement);
      inner.appendChild(copy);
      slice.appendChild(inner);
      frag.appendChild(slice);
      sliceEls[n] = slice;
    }

    warp.replaceChildren(frag);
    for (let n = 0; n < sliceCount; n++) {
      const innerChild = sliceEls[n].firstElementChild?.firstElementChild as HTMLElement | null;
      if (innerChild) applyClonedScrollTops(innerChild);
    }

    // Hide live panel during warp; show full-viewport warp overlay
    host.style.visibility = "hidden";
    host.style.pointerEvents = "none";
    overlay.style.display = "block";
    setSettled(false);

    const closing = !open;
    const startT = closing ? (tRef.current < 1 ? tRef.current : 0) : (tRef.current > 0 ? tRef.current : 1);
    const targetT = closing ? 1 : 0;
    const spanT = Math.abs(targetT - startT);
    const runMs = Math.max(120, Math.round(spanT * duration * 1000));

    const draw = (t: number): void => {
      tRef.current = t;
      const cols: ColEdge[] = new Array(sliceCount + 1);
      for (let n = 0; n <= sliceCount; n++) {
        cols[n] = colAtLeft(n * step, t, w, h, localTo);
      }

      for (let n = 0; n < sliceCount; n++) {
        const el = sliceEls[n];
        const a = cols[n];
        const b = cols[n + 1];
        const ha = Math.max(a.bottom - a.top, 0.5);
        const hb = Math.max(b.bottom - b.top, 0.5);
        const r = ha / hb;
        const leftBase = Math.floor((n / sliceCount) * w);
        const left = a.x - leftBase;
        const wide = Math.max(b.x - a.x, 0);
        const right = left + wide + clamp(1 - wide / step);

        el.style.transform = `matrix3d(${(r * right - left) / step},${(r * b.top - a.top) / step},0,${(r - 1) / step},0,${ha / h},0,0,0,0,1,0,${left},${a.top},0,1)`;
      }

      const topPts: string[] = new Array(sliceCount + 1);
      const botPts: string[] = new Array(sliceCount + 1);
      for (let n = 0; n <= sliceCount; n++) {
        const c = cols[n];
        topPts[n] = `${(ox + c.x).toFixed(1)}px ${(oy + c.top).toFixed(1)}px`;
        botPts[sliceCount - n] = `${(ox + c.x).toFixed(1)}px ${(oy + c.bottom).toFixed(1)}px`;
      }
      const path = `polygon(${topPts.join(",")},${botPts.join(",")})`;
      warp.style.clipPath = path;
      shade.style.clipPath = path;

      const alpha = t > 0.9 ? 1 - clamp((t - 0.9) / 0.1) : 1;
      overlay.style.opacity = String(alpha);
    };

    draw(startT);
    // Start the animation clock on the first rAF tick so initial layout/paint never eats into runMs
    let startTime: number | null = null;

    const frame = (now: number): void => {
      if (startTime === null) {
        startTime = now;
      }
      const lin = Math.min((now - startTime) / runMs, 1);
      const t = startT + (targetT - startT) * lin;
      draw(t);
      if (lin < 1) {
        rafRef.current = requestAnimationFrame(frame);
        return;
      }

      warp.replaceChildren();
      overlay.style.display = "none";
      overlay.style.opacity = "1";

      if (closing) {
        tRef.current = 1;
        setSettled(false);
        setMounted(false);
      } else {
        tRef.current = 0;
        host.style.visibility = "visible";
        host.style.pointerEvents = "auto";
        setSettled(true);
      }
    };

    rafRef.current = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafRef.current);
    };
  }, [open, mounted, anchorRef, align, duration, slices]);

  if (!mounted) return null;

  return (
    <>
      <div
        ref={hostRef}
        className={`ws-genie-host ${className}`}
        data-genie-window="true"
        role={role}
        aria-label={ariaLabel}
        style={{
          left: posRef.current.left,
          top: posRef.current.top,
          visibility: settled ? "visible" : "hidden",
          pointerEvents: settled ? "auto" : "none",
        }}
      >
        {children}
      </div>

      <div ref={overlayRef} className="ws-genie-overlay" aria-hidden="true" style={{ display: "none" }}>
        <div className="ws-genie-shade-blur">
          <div ref={shadeRef} className="ws-genie-shade" />
        </div>
        <div ref={warpRef} className="ws-genie-warp" />
      </div>
    </>
  );
}
