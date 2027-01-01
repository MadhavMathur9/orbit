import { useEffect, useMemo, useState } from "react";
import {
  PLANET_CATEGORIES,
  PLANET_CATEGORY_GROUPS,
  formatCategoryLabel,
  isPremadeCategory,
  sanitizeCategory,
  type PlanetCategory,
  type PlanetCategoryGroupId,
} from "../planet-store.ts";
import { CheckIcon, CloseIcon } from "./doc-icons.tsx";

interface AboutPanelProps {
  category: PlanetCategory;
  description: string;
  isCaptain: boolean;
  onUpdateCategory: (nextCat: PlanetCategory) => void;
  onUpdateDescription: (nextDesc: string) => void;
  onClose: () => void;
}

type FilterGroup = "all" | PlanetCategoryGroupId;

export function AboutPanel({
  category,
  description,
  isCaptain,
  onUpdateCategory,
  onUpdateDescription,
  onClose,
}: AboutPanelProps) {
  const [descDraft, setDescDraft] = useState(description);
  const [customDraft, setCustomDraft] = useState(() =>
    isPremadeCategory(category) ? "" : formatCategoryLabel(category)
  );
  const [activeGroup, setActiveGroup] = useState<FilterGroup>("all");
  const [savedPulse, setSavedPulse] = useState(false);

  useEffect(() => {
    setDescDraft(description);
  }, [description]);

  useEffect(() => {
    if (!isPremadeCategory(category)) {
      setCustomDraft(formatCategoryLabel(category));
    }
  }, [category]);

  const visibleCategories = useMemo(() => {
    if (activeGroup === "all") return PLANET_CATEGORIES;
    return PLANET_CATEGORIES.filter((c) => c.group === activeGroup);
  }, [activeGroup]);

  const currentLabel = formatCategoryLabel(category);
  const isCustomActive = !isPremadeCategory(category);

  const commitDescription = (): void => {
    if (!isCaptain) return;
    const trimmed = descDraft.trim().slice(0, 320);
    if (trimmed !== description.trim()) {
      onUpdateDescription(trimmed);
      setSavedPulse(true);
      window.setTimeout(() => setSavedPulse(false), 1500);
    }
  };

  const applyCustomCategory = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!isCaptain) return;
    const clean = customDraft.trim();
    if (!clean) return;
    const sanitized = sanitizeCategory(clean);
    onUpdateCategory(sanitized);
    setCustomDraft(isPremadeCategory(sanitized) ? "" : formatCategoryLabel(sanitized));
    setSavedPulse(true);
    window.setTimeout(() => setSavedPulse(false), 1500);
  };

  return (
    <aside className="ws-about-drawer" aria-label="About this Planet">
      <div className="ws-about-head">
        <div className="ws-crew-head-left">
          <h3 className="ws-crew-title">About Planet</h3>
          <span className="ws-about-cat-chip" title={`Current category: ${currentLabel}`}>
            {currentLabel}
          </span>
        </div>
        <div className="ws-tool-group">
          {savedPulse && (
            <span className="ws-about-saved-tag" aria-live="polite">
              <CheckIcon size={11} />
              <span>Saved</span>
            </span>
          )}
          <button
            type="button"
            className="ws-icon-btn"
            onClick={onClose}
            title="Close About panel"
            aria-label="Close About panel"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      <div className="ws-about-body">
        <section className="ws-about-section">
          <div className="ws-about-label-row">
            <span className="ws-pop-section-lbl">ABOUT THIS PLANET</span>
            <span className="ws-about-counter">{descDraft.length}/320</span>
          </div>
          <textarea
            className="ws-vis-about-input ws-about-textarea"
            rows={3}
            maxLength={320}
            disabled={!isCaptain}
            placeholder="Describe what this Planet is about..."
            value={descDraft}
            onChange={(e) => setDescDraft(e.target.value)}
            onBlur={commitDescription}
          />
          {!isCaptain && (
            <p className="ws-about-readonly-note">
              Only the Planet Captain can edit the description and category.
            </p>
          )}
        </section>

        <section className="ws-about-section">
          <div className="ws-about-label-row">
            <span className="ws-pop-section-lbl">CUSTOM CATEGORY</span>
            {isCustomActive && (
              <span className="ws-about-custom-active">Custom · {currentLabel}</span>
            )}
          </div>
          <form className="ws-about-custom-row" onSubmit={applyCustomCategory}>
            <input
              type="text"
              className="ws-about-custom-input"
              maxLength={32}
              disabled={!isCaptain}
              placeholder="Create your own category..."
              aria-label="Create custom category"
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
            />
            <button
              type="submit"
              className="ws-about-apply-btn"
              disabled={!isCaptain || !customDraft.trim()}
            >
              Apply
            </button>
          </form>
        </section>

        <section className="ws-about-section ws-about-cats-section">
          <div className="ws-about-label-row">
            <span className="ws-pop-section-lbl">CATEGORIES ({PLANET_CATEGORIES.length})</span>
          </div>

          <div className="ws-about-group-tabs" role="tablist" aria-label="Category groups">
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === "all"}
              className={`ws-about-group-tab ${activeGroup === "all" ? "is-active" : ""}`}
              onClick={() => setActiveGroup("all")}
            >
              All
            </button>
            {PLANET_CATEGORY_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={activeGroup === g.id}
                className={`ws-about-group-tab ${activeGroup === g.id ? "is-active" : ""}`}
                onClick={() => setActiveGroup(g.id)}
              >
                {g.shortLabel}
              </button>
            ))}
          </div>

          <div className="ws-about-cat-grid" role="group" aria-label="Premade planet categories">
            {visibleCategories.map((opt) => {
              const active = category.toLowerCase() === opt.id.toLowerCase();
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!isCaptain}
                  aria-pressed={active}
                  className={`ws-about-cat-pill ${active ? "is-active" : ""}`}
                  onClick={() => {
                    onUpdateCategory(opt.id);
                    setCustomDraft("");
                    setSavedPulse(true);
                    window.setTimeout(() => setSavedPulse(false), 1500);
                  }}
                >
                  <span>{opt.label}</span>
                  {active && <CheckIcon size={11} />}
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </aside>
  );
}
