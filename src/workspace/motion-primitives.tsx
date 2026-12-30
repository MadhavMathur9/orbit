import { useEffect, useMemo, useRef, useState } from "react";

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

/* ========================================================================== */
/* 1. ODOMETER NUMBER (Per-digit vertical reel + rolling motion blur)         */
/* ========================================================================== */
export interface OdometerNumberProps {
  value: number;
  suffix?: string;
  className?: string;
}

export function OdometerNumber({ value, suffix, className }: OdometerNumberProps) {
  const clean = Math.max(0, Math.round(value));
  const str = String(clean);
  const [rolling, setRolling] = useState(false);
  const prevRef = useRef(str);

  useEffect(() => {
    if (prevRef.current === str) return;
    prevRef.current = str;
    setRolling(true);
    const id = window.setTimeout(() => setRolling(false), 320);
    return () => window.clearTimeout(id);
  }, [str]);

  return (
    <span
      className={`ws-odo ${rolling ? "is-rolling" : ""}${className ? ` ${className}` : ""}`}
      aria-label={`${clean}${suffix ?? ""}`}
    >
      {str.split("").map((ch, idx) => {
        const digit = Number(ch);
        const key = str.length - idx;
        return (
          <span key={key} className="ws-odo-col" aria-hidden="true">
            <span
              className="ws-odo-strip"
              style={{ transform: `translateY(-${digit * 10}%)` }}
            >
              {DIGITS.map((d) => (
                <span key={d} className="ws-odo-cell">
                  {d}
                </span>
              ))}
            </span>
          </span>
        );
      })}
      {suffix && (
        <span className="ws-odo-suffix" aria-hidden="true">
          {suffix}
        </span>
      )}
    </span>
  );
}

/* ========================================================================== */
/* 2. TEXT MORPH (Sliding shared prefix + crossfading changed characters)     */
/* ========================================================================== */
export interface TextMorphProps {
  text: string;
  className?: string;
}

export function TextMorph({ text, className }: TextMorphProps) {
  const prevTextRef = useRef(text);
  const [prevText, setPrevText] = useState(text);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    if (prevTextRef.current !== text) {
      setPrevText(prevTextRef.current);
      prevTextRef.current = text;
      setEpoch((e) => e + 1);
    }
  }, [text]);

  const commonPrefixLen = useMemo(() => {
    const len = Math.min(prevText.length, text.length);
    let i = 0;
    while (i < len && prevText[i] === text[i]) i += 1;
    return i;
  }, [prevText, text]);

  return (
    <span className={`ws-text-morph${className ? ` ${className}` : ""}`}>
      {text.split("").map((ch, idx) => {
        const isShared = idx < commonPrefixLen || epoch === 0;
        const char = ch === " " ? "\u00A0" : ch;
        return (
          <span
            key={isShared ? `s-${idx}-${ch}` : `m-${epoch}-${idx}-${ch}`}
            className={`ws-text-morph-char ${isShared ? "is-shared" : "is-entering"}`}
            style={!isShared ? { animationDelay: `${Math.min(120, (idx - commonPrefixLen) * 16)}ms` } : undefined}
          >
            {char}
          </span>
        );
      })}
    </span>
  );
}

/* ========================================================================== */
/* 3. ICON SWAP (Soft blur crossfade + scale transition on state change)      */
/* ========================================================================== */
export interface IconSwapProps {
  swapKey: string | number | boolean;
  children: React.ReactNode;
  className?: string;
}

export function IconSwap({ swapKey, children, className }: IconSwapProps) {
  return (
    <span
      key={String(swapKey)}
      className={`ws-icon-swap${className ? ` ${className}` : ""}`}
    >
      {children}
    </span>
  );
}

/* ========================================================================== */
/* 4. RING TO CHECKBOX (Idle -> spinning ring -> checkbox draws checkmark)    */
/* ========================================================================== */
export interface RingCheckProps {
  state: "idle" | "loading" | "done";
  size?: number;
  className?: string;
}

export function RingCheck({ state, size = 14, className }: RingCheckProps) {
  return (
    <span
      className={`ws-ring-check is-${state}${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 18 18" width={size} height={size} fill="none">
        {state === "idle" && (
          <>
            <rect x="6" y="6" width="8.5" height="8.5" rx="2" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M4 11.5H3.5a1.5 1.5 0 0 1-1.5-1.5V3.5A1.5 1.5 0 0 1 3.5 2H10a1.5 1.5 0 0 1 1.5 1.5V4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </>
        )}
        {state === "loading" && (
          <circle
            className="ws-ring-spinner"
            cx="9"
            cy="9"
            r="6.2"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeDasharray="24 16"
          />
        )}
        {state === "done" && (
          <>
            <rect
              className="ws-ring-box"
              x="2.2"
              y="2.2"
              width="13.6"
              height="13.6"
              rx="4"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              className="ws-ring-tick"
              d="M5.4 9.3 7.9 11.8 12.8 6.4"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}
      </svg>
    </span>
  );
}

/* ========================================================================== */
/* 5. OVERSHOOT TOGGLE (Spring overshoot pill switch + brief thumb stretch)   */
/* ========================================================================== */
export interface OvershootSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
  compact?: boolean;
  title?: string;
  id?: string;
}

export function OvershootSwitch({
  checked,
  onChange,
  label,
  disabled = false,
  compact = false,
  title,
  id,
}: OvershootSwitchProps) {
  const [stretching, setStretching] = useState(false);

  const handleClick = (): void => {
    if (disabled) return;
    setStretching(true);
    window.setTimeout(() => setStretching(false), 260);
    onChange(!checked);
  };

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      title={title}
      onClick={handleClick}
      className={`ws-overshoot-switch ${checked ? "is-on" : ""} ${compact ? "is-compact" : ""} ${stretching ? "is-stretching" : ""}`}
    >
      <span className="ws-overshoot-track" aria-hidden="true">
        <span className="ws-overshoot-thumb" />
      </span>
      {label && <span className="ws-overshoot-label">{label}</span>}
    </button>
  );
}

/* ========================================================================== */
/* 6. DOT FIELD REVEAL (Asynchronously blinking dot field -> image fade-in)   */
/* ========================================================================== */
export interface DotFieldImageProps {
  src: string;
  alt: string;
  className?: string;
  gridSize?: number;
}

const DOT_DELAYS = [
  0, 140, 60, 220, 95,
  180, 35, 250, 120, 200,
  75, 210, 20, 165, 90,
  240, 110, 190, 45, 155,
  130, 55, 230, 85, 175,
];

export function DotFieldImage({ src, alt, className, gridSize = 5 }: DotFieldImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [minDelayDone, setMinDelayDone] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setMinDelayDone(false);
    const id = window.setTimeout(() => setMinDelayDone(true), 240);
    return () => window.clearTimeout(id);
  }, [src]);

  const revealed = loaded && minDelayDone;
  const totalDots = gridSize * gridSize;

  return (
    <span className={`ws-dotfield-wrap ${revealed ? "is-revealed" : ""}${className ? ` ${className}` : ""}`}>
      <span
        className="ws-dotfield-grid"
        style={{ gridTemplateColumns: `repeat(${gridSize}, 1fr)` }}
        aria-hidden="true"
      >
        {Array.from({ length: totalDots }, (_, idx) => (
          <span
            key={idx}
            className="ws-dotfield-dot"
            style={{ animationDelay: `${DOT_DELAYS[idx % DOT_DELAYS.length]}ms` }}
          />
        ))}
      </span>
      <img
        src={src}
        alt={alt}
        className="ws-dotfield-img"
        onLoad={() => setLoaded(true)}
        onError={() => setLoaded(true)}
      />
    </span>
  );
}

/* ========================================================================== */
/* 7. FLIPPING CHEVRON (180deg spring flip when collapsible panels open)      */
/* ========================================================================== */
export interface FlipChevronProps {
  open: boolean;
  size?: number;
  className?: string;
}

export function FlipChevron({ open, size = 12, className }: FlipChevronProps) {
  return (
    <span
      className={`ws-flip-chevron ${open ? "is-open" : ""}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  );
}

/* ========================================================================== */
/* 8. REASONING SCROLL (Edge fade mask + 2-line stepped AI thinking scroll)   */
/* ========================================================================== */
export interface ReasoningScrollProps {
  html: string;
  streaming: boolean;
  className?: string;
}

export function ReasoningScroll({ html, streaming, className }: ReasoningScrollProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastStepLenRef = useRef(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !streaming) return;
    if (html.length - lastStepLenRef.current < 48 && el.scrollTop > 0) return;
    lastStepLenRef.current = html.length;
    const lineHeight = 18;
    const target = Math.max(0, el.scrollHeight - el.clientHeight);
    const nextStep = Math.min(target, el.scrollTop + lineHeight * 2);
    el.scrollTo({
      top: target - el.scrollTop < lineHeight * 3 ? target : nextStep,
      behavior: "smooth",
    });
  }, [html, streaming]);

  return (
    <div
      ref={scrollRef}
      className={`ws-thinking-body ws-reasoning-scroll ws-rich-output ${streaming ? "is-streaming" : ""}${className ? ` ${className}` : ""}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/* ========================================================================== */
/* 10. STACKING BANNERS + ARC PATH ENTRY (Newest on top, older tucked back)   */
/* ========================================================================== */
export interface StackingBannerItem {
  id: string;
  text: string;
  tone?: "info" | "cobalt";
}

export interface StackingBannersProps {
  banners: StackingBannerItem[];
  onDismiss: (id: string) => void;
}

export function StackingBanners({ banners, onDismiss }: StackingBannersProps) {
  if (banners.length === 0) return null;
  const visible = banners.slice(0, 4);

  return (
    <div className="ws-stack-banners" role="region" aria-label="Workspace notifications">
      {visible.map((item, idx) => (
        <div
          key={item.id}
          className={`ws-stack-banner is-idx-${idx} ${item.tone === "cobalt" ? "is-cobalt" : ""}`}
          style={{ zIndex: 10 - idx }}
        >
          <span className="ws-stack-banner-text">{item.text}</span>
          <button
            type="button"
            className="ws-stack-banner-close"
            onClick={() => onDismiss(item.id)}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
