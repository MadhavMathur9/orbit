import { useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon, SearchIcon } from "./doc-icons.tsx";
import {
  getAllAvailableFonts,
  loadGoogleFont,
  loadGoogleFontsBatch,
  rememberCustomGoogleFont,
  type GoogleFontCategory,
  type PublicFontSpec,
} from "./google-fonts.ts";

interface FontPickerPopoverProps {
  activeFontName: string;
  mode?: "doc" | "board";
  align?: "left" | "center" | "right";
  onSelect: (font: PublicFontSpec) => void;
}

const CATEGORY_TABS: ReadonlyArray<{ id: "all" | GoogleFontCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "sans", label: "Sans" },
  { id: "serif", label: "Serif" },
  { id: "display", label: "Display" },
  { id: "handwriting", label: "Hand" },
  { id: "mono", label: "Mono" },
];

export function FontPickerPopover({
  activeFontName,
  mode = "doc",
  align = "left",
  onSelect,
}: FontPickerPopoverProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | GoogleFontCategory>("all");
  const [visibleLimit, setVisibleLimit] = useState(36);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, []);

  const allFonts = useMemo(() => getAllAvailableFonts(mode === "board"), [mode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allFonts.filter((f) => {
      if (category !== "all" && f.category !== category) return false;
      if (!q) return true;
      return f.name.toLowerCase().includes(q) || f.category.includes(q);
    });
  }, [allFonts, query, category]);

  const visibleFonts = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);

  // Lazily batch-load Google Font previews for the currently visible slice
  useEffect(() => {
    const names = visibleFonts.filter((f) => f.isGoogle).map((f) => f.name);
    if (names.length > 0) {
      loadGoogleFontsBatch(names);
    }
  }, [visibleFonts]);

  const exactMatchExists = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return allFonts.some((f) => f.name.toLowerCase() === q);
  }, [allFonts, query]);

  const handleChoose = (font: PublicFontSpec): void => {
    if (font.isGoogle) {
      void loadGoogleFont(font.name);
    }
    onSelect(font);
  };

  const handleLoadCustom = (): void => {
    const clean = query.trim();
    if (!clean) return;
    const spec = rememberCustomGoogleFont(clean);
    void loadGoogleFont(spec.name);
    onSelect(spec);
  };

  const alignClass =
    align === "right" ? "ws-pop-right" : align === "center" ? "ws-pop-center" : "";

  return (
    <div
      className={`ws-tb-popover ws-font-picker-pop ${alignClass}`}
      role="dialog"
      aria-label="Choose Google Font"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ws-font-picker-search">
        <SearchIcon size={12} />
        <input
          ref={inputRef}
          type="text"
          className="ws-font-picker-input"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setVisibleLimit(40);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && filtered.length === 0 && query.trim()) {
              e.preventDefault();
              handleLoadCustom();
            }
          }}
          placeholder={`Search ${allFonts.length}+ Google Fonts...`}
          aria-label="Search Google Fonts"
        />
        {query && (
          <button
            type="button"
            className="ws-font-picker-clear"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            aria-label="Clear font search"
          >
            <CloseIcon size={10} />
          </button>
        )}
      </div>

      <div className="ws-font-cat-row" role="tablist" aria-label="Font categories">
        {CATEGORY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={category === tab.id}
            className={`ws-font-cat-btn ${category === tab.id ? "is-active" : ""}`}
            onClick={() => {
              setCategory(tab.id);
              setVisibleLimit(40);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        className="ws-font-picker-list"
        role="listbox"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 40 && visibleLimit < filtered.length) {
            setVisibleLimit((n) => Math.min(filtered.length, n + 32));
          }
        }}
      >
        {visibleFonts.map((f) => {
          const isActive = f.name.toLowerCase() === activeFontName.toLowerCase();
          return (
            <button
              key={`${f.name}-${f.nativeBoardId ?? "g"}`}
              type="button"
              role="option"
              aria-selected={isActive}
              className={`ws-pop-item ws-font-item ${isActive ? "is-active" : ""}`}
              onClick={() => handleChoose(f)}
            >
              <span className="ws-font-sample" style={{ fontFamily: f.cssValue }}>
                {f.name}
              </span>
              <span className="ws-pop-hint">{f.nativeBoardId ? "canvas" : f.category}</span>
            </button>
          );
        })}

        {query.trim().length >= 2 && !exactMatchExists && (
          <button
            type="button"
            className="ws-pop-item ws-font-custom-load"
            onClick={handleLoadCustom}
          >
            <span>Load &ldquo;{query.trim()}&rdquo; from Google Fonts</span>
            <span className="ws-pop-hint">live</span>
          </button>
        )}

        {filtered.length === 0 && query.trim().length < 2 && (
          <div className="ws-font-empty">Type any Google Font name to search or load live.</div>
        )}
      </div>

      <div className="ws-font-picker-foot">
        <span>{filtered.length} fonts</span>
        <span>Google Public Fonts</span>
      </div>
    </div>
  );
}
