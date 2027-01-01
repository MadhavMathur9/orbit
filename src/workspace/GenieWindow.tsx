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
  className?: string;
  role?: string;
  ariaLabel?: string;
  children: React.ReactNode;
}

const CURVE_STEPS = 20;
const clamp = (x: number): number => Math.min(Math.max(x, 0), 1);
const smooth = (x: number): number => x * x * (3 - 2 * x);

/**
 * Horizontal transpose of Framer's GenieWindow funnel math:
 * At progress t in [0, 1] (0 = fully open, 1 = poured inside the left-rail button),
 * first the top & bottom edges bend into a curved S-funnel toward the anchor button,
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
  duration = 0.44,
  className = "",
  role = "dialog",
  ariaLabel,
  children,
}: GenieWindowProps) {
  const [mounted, setMounted] = useState(open);
  const [settled, setSettled] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  const rafRef = useRef<number>(0);
  const tRef = useRef<number>(open ? 0 : 1);
  const prevOpenRef = useRef<boolean>(false);
  const posRef = useRef<{ left: number; top: number }>({ left: 62, top: 64 });

  // Mount immediately when open flips true so useLayoutEffect can measure & animate before first paint
  if (open && !mounted) {
    setMounted(true);
    setSettled(false);
  }

  // Reposition cleanly on viewport resize while open & settled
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

    const stage = stageRef.current;
    const host = hostRef.current;
    const anchor = anchorRef.current;

    if (!stage || !host || !anchor) {
      if (!open) setMounted(false);
      return;
    }

    const anchorRect = anchor.getBoundingClientRect();
    const w = host.offsetWidth;
    const h = host.offsetHeight;

    if (w <= 2 || h <= 2 || prefersReducedMotion()) {
      cancelAnimationFrame(rafRef.current);
      host.classList.remove("is-warping");
      if (open) {
        const pos = computeAnchoredPosition(anchorRect, Math.max(w, 220), Math.max(h, 80), align);
        posRef.current = pos;
        stage.style.clipPath = "";
        host.style.transform = "";
        host.style.opacity = "1";
        host.style.visibility = "visible";
        host.style.left = `${pos.left}px`;
        host.style.top = `${pos.top}px`;
        host.style.pointerEvents = "auto";
        tRef.current = 0;
        prevOpenRef.current = true;
        setSettled(true);
      } else {
        host.style.opacity = "0";
        host.style.visibility = "hidden";
        host.style.pointerEvents = "none";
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
    const pos = open ? computeAnchoredPosition(anchorRect, w, h, align) : posRef.current;
    posRef.current = pos;
    host.style.left = `${pos.left}px`;
    host.style.top = `${pos.top}px`;

    const wx = pos.left;
    const wy = pos.top;

    // Anchor rect in popup's local coordinate space (to.left/right < 0 for left rail)
    const localTo: LocalRect = {
      left: anchorRect.left - wx,
      right: anchorRect.right - wx,
      top: anchorRect.top - wy,
      bottom: anchorRect.bottom - wy,
    };

    host.classList.add("is-warping");
    host.style.visibility = "visible";
    host.style.pointerEvents = "none";
    setSettled(false);

    const closing = !open;
    const startT = closing
      ? tRef.current < 1
        ? tRef.current
        : 0
      : tRef.current > 0
        ? tRef.current
        : 1;
    const targetT = closing ? 1 : 0;
    const spanT = Math.abs(targetT - startT);
    const runMs = Math.max(120, Math.round(spanT * duration * 1000));

    const step = w / CURVE_STEPS;
    const topPts = new Array<string>(CURVE_STEPS + 1);
    const botPts = new Array<string>(CURVE_STEPS + 1);

    const draw = (t: number): void => {
      tRef.current = t;

      // Compute Framer's curved S-funnel columns across the window width
      let firstCol!: ColEdge;
      let lastCol!: ColEdge;
      for (let n = 0; n <= CURVE_STEPS; n++) {
        const c = colAtLeft(n * step, t, w, h, localTo);
        if (n === 0) firstCol = c;
        if (n === CURVE_STEPS) lastCol = c;
        topPts[n] = `${(wx + c.x).toFixed(1)}px ${(wy + c.top).toFixed(1)}px`;
        botPts[CURVE_STEPS - n] = `${(wx + c.x).toFixed(1)}px ${(wy + c.bottom).toFixed(1)}px`;
      }

      // Single-layer GPU perspective homography mapping the live panel into the funnel trapezoid
      const a = firstCol;
      const b = lastCol;
      const bx = Math.max(b.x, a.x + 1);
      const ha = Math.max(a.bottom - a.top, 0.5);
      const hb = Math.max(b.bottom - b.top, 0.5);
      const r = ha / hb;

      const m11 = (r * bx - a.x) / w;
      const m12 = (r * b.top - a.top) / w;
      const m14 = (r - 1) / w;
      const m22 = ha / h;

      host.style.transform = `matrix3d(${m11},${m12},0,${m14},0,${m22},0,0,0,0,1,0,${a.x},${a.top},0,1)`;
      stage.style.clipPath = `polygon(${topPts.join(",")},${botPts.join(",")})`;

      const alpha = t > 0.88 ? 1 - clamp((t - 0.88) / 0.12) : 1;
      host.style.opacity = String(alpha);
    };

    // Draw initial frame synchronously before first paint (zero flash)
    draw(startT);

    // Start animation clock on the first rAF tick so initial mount never eats into runMs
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

      if (closing) {
        // Stay hidden immediately until React unmounts — never reset transform/opacity/clipPath
        // back to full open state before unmount (prevents 1-frame close flicker).
        host.style.opacity = "0";
        host.style.visibility = "hidden";
        host.style.pointerEvents = "none";
        host.classList.remove("is-warping");
        tRef.current = 1;
        setSettled(false);
        setMounted(false);
      } else {
        stage.style.clipPath = "";
        host.style.transform = "";
        host.style.opacity = "1";
        host.style.visibility = "visible";
        host.classList.remove("is-warping");
        tRef.current = 0;
        host.style.pointerEvents = "auto";
        setSettled(true);
      }
    };

    rafRef.current = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafRef.current);
    };
  }, [open, mounted, anchorRef, align, duration]);

  if (!mounted) return null;

  return (
    <div ref={stageRef} className="ws-genie-stage">
      <div
        ref={hostRef}
        className={`ws-genie-host ${className}`}
        data-genie-window="true"
        role={role}
        aria-label={ariaLabel}
        style={{
          left: posRef.current.left,
          top: posRef.current.top,
          pointerEvents: settled ? "auto" : "none",
        }}
      >
        {children}
      </div>
    </div>
  );
}
