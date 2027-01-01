import { useEffect, useMemo, useRef, useState } from "react";
import {
  PLANET_CATEGORIES,
  PLANET_CATEGORY_GROUPS,
  formatCategoryLabel,
  isPremadeCategory,
  sanitizeCategory,
  type PlanetCategory,
  type PlanetCategoryGroupId,
} from "../planet-store.ts";
import { CheckIcon, ChevronDownIcon, CloseIcon } from "./doc-icons.tsx";

interface CategoryComboboxProps {
  value: PlanetCategory;
  onChange: (next: PlanetCategory) => void;
  placeholder?: string;
}

export function CategoryCombobox({
  value,
  onChange,
  placeholder = "Type any category or pick below...",
}: CategoryComboboxProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => formatCategoryLabel(value));
  const [filtering, setFiltering] = useState(false);
  const [group, setGroup] = useState<"all" | PlanetCategoryGroupId>("all");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraft(formatCategoryLabel(value));
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const trimmed = draft.trim();
  const q = filtering ? trimmed.toLowerCase() : "";
  const showCustomRow = trimmed.length > 0 && !isPremadeCategory(trimmed);

  const items = useMemo(() => {
    return PLANET_CATEGORIES.filter((opt) => {
      if (q) {
        return (
          opt.label.toLowerCase().includes(q) ||
          opt.id.toLowerCase().includes(q) ||
          opt.group.toLowerCase().includes(q)
        );
      }
      return group === "all" || opt.group === group;
    });
  }, [q, group]);

  const activeKey = sanitizeCategory(trimmed || value).toLowerCase();

  const commitText = (raw: string): void => {
    const clean = sanitizeCategory(raw);
    onChange(clean);
    setDraft(formatCategoryLabel(clean));
    setFiltering(false);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className={`ws-cat-combo ${open ? "is-open" : ""}`}>
      <div className="ws-cat-combo-control">
        <input
          ref={inputRef}
          type="text"
          className="ws-cat-combo-input"
          role="combobox"
          autoComplete="off"
          maxLength={32}
          value={draft}
          placeholder={placeholder}
          aria-expanded={open}
          aria-autocomplete="list"
          onFocus={() => {
            setFiltering(false);
            setOpen(true);
          }}
          onClick={() => {
            if (!open) {
              setFiltering(false);
              setOpen(true);
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            setFiltering(true);
            if (next.trim()) onChange(sanitizeCategory(next));
            if (!open) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitText(draft || "engineering");
            } else if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
            }
          }}
        />
        {trimmed.length > 0 && (
          <button
            type="button"
            className="ws-cat-combo-btn"
            aria-label="Clear category"
            onMouseDown={(e) => {
              e.preventDefault();
              setDraft("");
              setFiltering(true);
              setOpen(true);
              inputRef.current?.focus();
            }}
          >
            <CloseIcon size={11} />
          </button>
        )}
        <button
          type="button"
          className="ws-cat-combo-btn ws-cat-combo-chev"
          aria-label="Toggle category list"
          aria-expanded={open}
          onMouseDown={(e) => {
            e.preventDefault();
            if (open) {
              setOpen(false);
            } else {
              setFiltering(false);
              setOpen(true);
              inputRef.current?.focus();
            }
          }}
        >
          <ChevronDownIcon size={13} />
        </button>
      </div>

      {open && (
        <div className="ws-cat-combo-pop" role="listbox" aria-label="Planet categories">
          {showCustomRow && (
            <button
              type="button"
              className="ws-cat-combo-custom"
              onMouseDown={(e) => {
                e.preventDefault();
                commitText(trimmed);
              }}
            >
              <span className="ws-cat-combo-plus" aria-hidden="true">+</span>
              <span className="ws-cat-combo-custom-txt">
                Use custom &ldquo;{sanitizeCategory(trimmed)}&rdquo;
              </span>
              <kbd className="ws-cat-combo-kbd">Enter</kbd>
            </button>
          )}

          {!q && (
            <div className="ws-about-group-tabs" role="tablist" aria-label="Category groups">
              <button
                type="button"
                role="tab"
                aria-selected={group === "all"}
                className={`ws-about-group-tab ${group === "all" ? "is-active" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setGroup("all");
                }}
              >
                All
              </button>
              {PLANET_CATEGORY_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  aria-selected={group === g.id}
                  className={`ws-about-group-tab ${group === g.id ? "is-active" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setGroup(g.id);
                  }}
                >
                  {g.shortLabel}
                </button>
              ))}
            </div>
          )}

          <div className="ws-about-cat-grid ws-cat-combo-grid">
            {items.length === 0 ? (
              <div className="ws-cat-combo-empty">Press Enter to use this custom category.</div>
            ) : (
              items.map((opt) => {
                const active = opt.id.toLowerCase() === activeKey;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`ws-about-cat-pill ${active ? "is-active" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitText(opt.id);
                    }}
                  >
                    <span>{opt.label}</span>
                    {active && <CheckIcon size={11} />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
