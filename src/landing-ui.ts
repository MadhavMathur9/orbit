import { createAccountController, type AccountTab } from "./account-ui.ts";
import {
  buildAvatarNode,
  getCachedAuthUser,
  hydrateAuthSession,
  loginAccount,
  logoutAccount,
  registerAccount,
  startOAuthFlow,
  subscribeAuthUser,
} from "./auth-client.ts";
import { AUTH_STORAGE_KEY } from "./landing-ui-keys.ts";
import type { OrbitEngine } from "./orbit-engine.ts";
import { getTheme, subscribeTheme, toggleTheme, type OrbitTheme } from "./theme.ts";
import {
  CURATED_SEED_SLUGS,
  PLANET_CATEGORIES,
  clearAllLocalOrbitData,
  createPlanet,
  deletePlanet,
  deletePlanetIndexedDb,
  ensurePlanetForSlug,
  formatCategoryLabel,
  getCategoryGroup,
  getLocalIdentity,
  isPremadeCategory,
  listPublicPlanets,
  listUserPlanets,
  purgeExpiredEphemeralPlanets,
  randomPlanetSlug,
  refreshPublicPlanetsFromServer,
  reportPlanet,
  sanitizeCategory,
  updateLocalCallsign,
  upsertPlanet,
  wasPlanetLocallyExpired,
  type PlanetCategoryGroupId,
  type PlanetRecord,
  type PlanetStarterData,
  type PlanetVisibility,
} from "./planet-store.ts";
import { createWordmarkMatrix } from "./wordmark-matrix.ts";

export type AppPage =
  | "home"
  | "explore"
  | "learn"
  | "signin"
  | "dashboard"
  | "account"
  | "profile"
  | "workspace";

export { AUTH_STORAGE_KEY };

export function getSignedInUser(): string | null {
  const cached = getCachedAuthUser();
  if (cached?.username) return cached.username;
  try {
    const val = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!val || !val.trim() || val.includes("·")) return null;
    return val.trim();
  } catch {
    return null;
  }
}

export function isUserSignedIn(): boolean {
  return getSignedInUser() !== null;
}

interface RouteMatch {
  page: AppPage;
  slug?: string;
  username?: string;
}

function resolveRouteFromLocation(): RouteMatch {
  const rawPath = window.location.pathname;
  const path = rawPath.toLowerCase();
  if (path.startsWith("/p/")) {
    const slug = rawPath.slice(3).split("/")[0]?.trim() || randomPlanetSlug();
    return { page: "workspace", slug };
  }
  if (path === "/account" || path.startsWith("/account/")) {
    return { page: "account" };
  }
  const profileMatch = rawPath.match(/^\/u\/([a-zA-Z0-9_-]{1,32})\/?$/);
  if (profileMatch) {
    return { page: "profile", username: profileMatch[1].toLowerCase() };
  }
  if (path === "/dashboard" || path.startsWith("/dashboard/")) {
    return { page: "dashboard" };
  }
  if (path === "/explore" || path.startsWith("/explore/")) return { page: "explore" };
  if (path === "/learn" || path.startsWith("/learn/")) return { page: "learn" };
  if (
    path === "/signin" ||
    path.startsWith("/signin/") ||
    path === "/register" ||
    path.startsWith("/register/") ||
    path === "/signup"
  ) {
    return { page: "signin" };
  }
  return { page: "home" };
}

function resolveAuthModeFromLocation(): "signin" | "register" {
  const path = window.location.pathname.toLowerCase();
  if (path === "/register" || path.startsWith("/register/") || path === "/signup") {
    return "register";
  }
  return "signin";
}

function measureHeroObstacles(canvas: HTMLCanvasElement): [number, number, number, number][] {
  const rects: [number, number, number, number][] = [];
  const cRect = canvas.getBoundingClientRect();
  if (cRect.width <= 0 || cRect.height <= 0) return rects;

  const pad = 14;
  const pushRect = (r: { left: number; top: number; right: number; bottom: number }): void => {
    if (r.right - r.left < 2 || r.bottom - r.top < 2) return;
    rects.push([
      r.left - cRect.left - pad,
      r.top - cRect.top - pad,
      r.right - cRect.left + pad,
      r.bottom - cRect.top + pad,
    ]);
  };

  const heroTitle = document.getElementById("hero-title");
  if (heroTitle) {
    const range = document.createRange();
    range.selectNodeContents(heroTitle);
    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 2 && r.height > 2
    );

    if (clientRects.length > 0) {
      const merged: { left: number; top: number; right: number; bottom: number }[] = [];
      for (const r of clientRects) {
        const last = merged[merged.length - 1];
        if (last && Math.abs(r.top - last.top) < 6) {
          last.left = Math.min(last.left, r.left);
          last.top = Math.min(last.top, r.top);
          last.right = Math.max(last.right, r.right);
          last.bottom = Math.max(last.bottom, r.bottom);
        } else {
          merged.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
        }
      }
      for (const m of merged.slice(0, 3)) {
        pushRect(m);
      }
    } else {
      pushRect(heroTitle.getBoundingClientRect());
    }
  }

  const actionButtons = Array.from(
    document.querySelectorAll<HTMLElement>(
      "#hero-actions .btn, .home-auth-slot button, .home-auth-slot .auth-avatar-btn"
    )
  );
  for (const btn of actionButtons) {
    if (rects.length >= 8) break;
    pushRect(btn.getBoundingClientRect());
  }

  return rects;
}

export interface LandingUiController {
  getPage: () => AppPage;
  navigate: (page: AppPage, pushHistory?: boolean, slug?: string) => void;
  syncObstacles: () => void;
}

export function initLandingUi(
  engine: OrbitEngine,
  canvas: HTMLCanvasElement,
  onAuthChange?: (signedIn: boolean) => void
): LandingUiController {
  const html = document.documentElement;
  const pageHome = document.getElementById("page-home");
  const pageExplore = document.getElementById("page-explore");
  const pageSignin = document.getElementById("page-signin");
  const pageDashboard = document.getElementById("page-dashboard");
  const pageAccount = document.getElementById("page-account");
  const pageUserProfile = document.getElementById("page-user-profile");
  const pageWorkspace = document.getElementById("page-workspace");
  const workspaceRoot = document.getElementById("workspace-root");

  const navTriggers = Array.from(document.querySelectorAll<HTMLElement>("[data-navigate]"));
  const heroContainer = document.querySelector<HTMLElement>(".hero-container");
  const heroCreateBtn = document.getElementById("hero-create-btn");
  const workspaceFrame = document.getElementById("workspace-frame");
  const layoutButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-layout-btn]")
  );

  const exploreCatFilters = document.getElementById("explore-cat-filters");
  const statusButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-status-filter]")
  );
  const planetsGrid = document.getElementById("planets-grid");
  const exploreSearch = document.getElementById("explore-search") as HTMLInputElement | null;
  const exploreEmpty = document.getElementById("explore-empty");

  const micBtn = document.getElementById("preview-mic-btn") as HTMLButtonElement | null;
  const musicBtn = document.getElementById("preview-music-btn") as HTMLButtonElement | null;
  const trackLabel = document.getElementById("preview-track-label");

  const modalBackdrop = document.getElementById("modal-backdrop");
  const modalReport = document.getElementById("modal-report");
  const openModalButtons = Array.from(
    document.querySelectorAll<HTMLElement>("[data-open-modal]")
  );
  const closeModalButtons = Array.from(
    document.querySelectorAll<HTMLElement>("[data-close-modal]")
  );

  const reportForm = document.getElementById("report-form") as HTMLFormElement | null;
  const reportCategory = document.getElementById("report-category") as HTMLSelectElement | null;
  const reportNotes = document.getElementById("report-notes") as HTMLInputElement | null;
  const reportFeedback = document.getElementById("report-feedback");

  const dashboardGrid = document.getElementById("dashboard-grid");
  const dashboardEmpty = document.getElementById("dashboard-empty");
  const dashEmptyTitle = document.getElementById("dash-empty-title");
  const dashEmptyDesc = document.getElementById("dash-empty-desc");
  const dashEmptyAction = document.getElementById("dash-empty-action") as HTMLButtonElement | null;
  const dashIdentityNote = document.getElementById("dash-identity-note");
  const dashCallsignBtn = document.getElementById("dash-callsign-btn");
  const dashCallsignValue = document.getElementById("dash-callsign-value");
  const dashCallsignForm = document.getElementById("dash-callsign-form") as HTMLFormElement | null;
  const dashCallsignInput = document.getElementById("dash-callsign-input") as HTMLInputElement | null;
  const dashCallsignCancel = document.getElementById("dash-callsign-cancel");
  const dashKpiActive = document.getElementById("dash-kpi-active");
  const dashKpiPersistent = document.getElementById("dash-kpi-persistent");
  const dashKpiPublished = document.getElementById("dash-kpi-published");
  const dashKpiEphemeral = document.getElementById("dash-kpi-ephemeral");
  const dashCountAll = document.getElementById("dash-count-all");
  const dashCountPersistent = document.getElementById("dash-count-persistent");
  const dashCountEphemeral = document.getElementById("dash-count-ephemeral");
  const dashCountPublished = document.getElementById("dash-count-published");
  const dashCountArchived = document.getElementById("dash-count-archived");
  const dashFilterTabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-dash-filter]"));
  const dashCreatePrivateBtn = document.getElementById("dash-create-private-btn");
  const dashCreatePublicBtn = document.getElementById("dash-create-public-btn");
  const dashNewTitle = document.getElementById("dash-new-title") as HTMLInputElement | null;
  const dashNewAbout = document.getElementById("dash-new-about") as HTMLInputElement | null;
  const dashCatCombobox = document.getElementById("dash-cat-combobox");
  const dashNewCategory = document.getElementById("dash-new-category") as HTMLInputElement | null;
  const dashCatClear = document.getElementById("dash-cat-clear") as HTMLButtonElement | null;
  const dashCatToggle = document.getElementById("dash-cat-toggle") as HTMLButtonElement | null;
  const dashCatPopover = document.getElementById("dash-cat-popover");
  const dashCatCustomRow = document.getElementById("dash-cat-custom-row") as HTMLButtonElement | null;
  const dashCatCustomText = document.getElementById("dash-cat-custom-text");
  const dashCatTabs = document.getElementById("dash-cat-tabs");
  const dashCatGrid = document.getElementById("dash-cat-grid");

  let dashCatOpen = false;
  let dashCatGroup: "all" | PlanetCategoryGroupId = "all";
  let dashCatFiltering = false;
  let dashCatSelected = "engineering";

  const makeCheckSvg = (): SVGSVGElement => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", "M20 6 9 17l-5-5");
    svg.append(p);
    return svg;
  };

  const renderDashCatPopover = (): void => {
    if (!dashCatGrid || !dashNewCategory) return;
    const rawVal = dashNewCategory.value.trim();
    const q = dashCatFiltering ? rawVal.toLowerCase() : "";

    if (dashCatClear) {
      dashCatClear.hidden = rawVal.length === 0;
    }

    const showCustomRow =
      rawVal.length > 0 && !isPremadeCategory(rawVal);
    if (dashCatCustomRow && dashCatCustomText) {
      dashCatCustomRow.hidden = !showCustomRow;
      if (showCustomRow) {
        dashCatCustomText.textContent = `Use custom "${sanitizeCategory(rawVal)}"`;
      }
    }

    if (dashCatTabs) {
      dashCatTabs.hidden = q.length > 0;
    }

    const items = PLANET_CATEGORIES.filter((opt) => {
      if (q) {
        return (
          opt.label.toLowerCase().includes(q) ||
          opt.id.toLowerCase().includes(q) ||
          opt.group.toLowerCase().includes(q)
        );
      }
      return dashCatGroup === "all" || opt.group === dashCatGroup;
    });

    dashCatGrid.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "dash-cat-empty";
      empty.textContent = "Press Enter to use this custom category.";
      dashCatGrid.append(empty);
      return;
    }

    const activeKey = sanitizeCategory(rawVal || dashCatSelected).toLowerCase();
    for (const opt of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = opt.id.toLowerCase() === activeKey;
      btn.className = `dash-cat-opt ${isActive ? "is-active" : ""}`;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(isActive));
      const lbl = document.createElement("span");
      lbl.textContent = opt.label;
      btn.append(lbl);
      if (isActive) btn.append(makeCheckSvg());
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        dashCatSelected = opt.id;
        dashNewCategory.value = opt.label;
        dashCatFiltering = false;
        setDashCatOpen(false);
        renderDashCatPopover();
      });
      dashCatGrid.append(btn);
    }
  };

  const setDashCatOpen = (nextOpen: boolean): void => {
    dashCatOpen = nextOpen;
    if (dashCatCombobox) dashCatCombobox.classList.toggle("is-open", nextOpen);
    if (dashCatPopover) dashCatPopover.hidden = !nextOpen;
    if (dashNewCategory) dashNewCategory.setAttribute("aria-expanded", String(nextOpen));
    if (dashCatToggle) dashCatToggle.setAttribute("aria-expanded", String(nextOpen));
    if (nextOpen) renderDashCatPopover();
  };

  dashNewCategory?.addEventListener("focus", () => {
    dashCatFiltering = false;
    setDashCatOpen(true);
  });

  dashNewCategory?.addEventListener("click", () => {
    if (!dashCatOpen) {
      dashCatFiltering = false;
      setDashCatOpen(true);
    }
  });

  dashNewCategory?.addEventListener("input", () => {
    dashCatFiltering = true;
    const val = dashNewCategory.value.trim();
    if (val) dashCatSelected = sanitizeCategory(val);
    if (!dashCatOpen) setDashCatOpen(true);
    else renderDashCatPopover();
  });

  dashNewCategory?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = dashNewCategory.value.trim();
      if (val) {
        dashCatSelected = sanitizeCategory(val);
        dashNewCategory.value = formatCategoryLabel(dashCatSelected);
      }
      dashCatFiltering = false;
      setDashCatOpen(false);
      renderDashCatPopover();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDashCatOpen(false);
    }
  });

  dashCatClear?.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (!dashNewCategory) return;
    dashNewCategory.value = "";
    dashCatFiltering = true;
    dashNewCategory.focus();
    setDashCatOpen(true);
  });

  dashCatToggle?.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (dashCatOpen) {
      setDashCatOpen(false);
    } else {
      dashCatFiltering = false;
      dashNewCategory?.focus();
      setDashCatOpen(true);
    }
  });

  dashCatCustomRow?.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (!dashNewCategory) return;
    const val = dashNewCategory.value.trim();
    if (!val) return;
    dashCatSelected = sanitizeCategory(val);
    dashNewCategory.value = formatCategoryLabel(dashCatSelected);
    dashCatFiltering = false;
    setDashCatOpen(false);
    renderDashCatPopover();
  });

  dashCatTabs?.addEventListener("mousedown", (e) => {
    const tab = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-dash-cat-group]");
    if (!tab) return;
    e.preventDefault();
    const grp = (tab.dataset.dashCatGroup || "all") as "all" | PlanetCategoryGroupId;
    dashCatGroup = grp;
    for (const other of Array.from(dashCatTabs.querySelectorAll<HTMLButtonElement>("[data-dash-cat-group]"))) {
      const active = other === tab;
      other.classList.toggle("is-active", active);
      other.setAttribute("aria-selected", String(active));
    }
    renderDashCatPopover();
  });

  document.addEventListener("pointerdown", (e) => {
    if (!dashCatOpen || !dashCatCombobox) return;
    if (!dashCatCombobox.contains(e.target as Node)) {
      setDashCatOpen(false);
    }
  });

  renderDashCatPopover();
  const dashPrivateBadge = document.getElementById("dash-private-badge");
  const dashSearch = document.getElementById("dash-search") as HTMLInputElement | null;
  const dashSearchWrap = dashSearch?.closest<HTMLElement>(".dash-search-wrap") || null;
  const dashSort = document.getElementById("dash-sort") as HTMLSelectElement | null;
  const dashWipeBtn = document.getElementById("dash-wipe-btn") as HTMLButtonElement | null;
  const dashImportBtn = document.getElementById("dash-import-btn");
  const dashImportFile = document.getElementById("dash-import-file") as HTMLInputElement | null;

  const authTabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-auth-tab]"));
  const authTitle = document.getElementById("auth-title");
  const authSubtitle = document.getElementById("auth-subtitle");
  const authRegisterFields = document.getElementById("auth-register-fields");
  const authConfirmWrap = document.getElementById("auth-confirm-wrap");
  const authUsername = document.getElementById("auth-username") as HTMLInputElement | null;
  const authDisplayName = document.getElementById("auth-display-name") as HTMLInputElement | null;
  const authIdentifierLabel = document.getElementById("auth-identifier-label");
  const authEmail = document.getElementById("auth-email") as HTMLInputElement | null;
  const authPassword = document.getElementById("auth-password") as HTMLInputElement | null;
  const authConfirm = document.getElementById("auth-confirm") as HTMLInputElement | null;
  const authSubmitBtn = document.getElementById("auth-submit-btn") as HTMLButtonElement | null;
  const authFeedback = document.getElementById("auth-feedback");
  const authGuestNote = document.getElementById("auth-guest-note");
  const authForm = document.getElementById("auth-form") as HTMLFormElement | null;
  const ssoButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-sso]"));

  const authSlots = Array.from(document.querySelectorAll<HTMLElement>("[data-auth-area]"));
  const homeScrollTrack = document.getElementById("home-scroll-track");
  const homeChapterPanels = Array.from(
    document.querySelectorAll<HTMLElement>(".home-chapter-panel[data-chapter]")
  );
  const homeChapterTargets = Array.from(
    document.querySelectorAll<HTMLElement>("[data-chapter-target]")
  );
  const homeRailDots = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".home-rail-dot[data-chapter-target]")
  );
  const homeWordmarkCanvas = document.getElementById("home-wordmark-canvas") as HTMLCanvasElement | null;
  const homeWordmark = homeWordmarkCanvas ? createWordmarkMatrix(homeWordmarkCanvas) : null;
  const homeSocialsToggle = document.getElementById("home-socials-toggle") as HTMLButtonElement | null;
  const homeSocialsTray = document.getElementById("home-socials-tray");
  let activeHomeChapter = 0;

  const initialRoute = resolveRouteFromLocation();
  let activePage: AppPage = initialRoute.page;
  let activeSlug: string | undefined = initialRoute.slug;
  let activeProfileUsername: string | undefined = initialRoute.username;
  let pendingAccountTab: AccountTab = "profile";
  let returnPage: AppPage = activePage === "signin" ? "home" : activePage;
  let authMode: "signin" | "register" = resolveAuthModeFromLocation();
  let modalOpen = false;
  let activeCategory = "all";
  let activeStatus = "all";
  let reportingSlug = "";
  let unmountWorkspace: (() => void) | null = null;
  let workspaceMountToken = 0;
  let dashFilter: "all" | "persistent" | "ephemeral" | "published" | "archived" = "all";
  let dashQuery = "";
  let dashSortMode: "updated" | "name" = "updated";
  let pendingDeleteSlug: string | null = null;
  let pendingWipeConfirm = false;

  const syncHomeChapters = (): void => {
    if (activePage !== "home") {
      homeWordmark?.stop();
      return;
    }

    const desktopMode = window.innerWidth > 860;
    const totalScrollable = Math.max(
      1,
      (homeScrollTrack?.offsetHeight || document.documentElement.scrollHeight) - window.innerHeight
    );
    const progress = desktopMode
      ? Math.max(0, Math.min(1, window.scrollY / totalScrollable))
      : 0;
    engine.setScrollProgress(progress);

    if (!desktopMode) {
      engine.setActiveChapter(0);
      pageHome?.classList.remove("is-scrolled");
      pageHome?.classList.remove("is-wide-stage");
      if (heroContainer) (heroContainer as HTMLElement & { inert: boolean }).inert = false;
      for (const panel of homeChapterPanels) {
        (panel as HTMLElement & { inert: boolean }).inert = false;
      }
      homeWordmark?.rebuild();
      homeWordmark?.start();
      return;
    }

    const count = Math.max(1, homeChapterPanels.length);
    const nextChapter = Math.min(count - 1, Math.floor(progress * count * 0.999));
    const chapterChanged = nextChapter !== activeHomeChapter;
    activeHomeChapter = nextChapter;
    engine.setActiveChapter(nextChapter);
    const scrolledAway = nextChapter >= 1 || window.scrollY > 36;
    pageHome?.classList.toggle("is-scrolled", scrolledAway);
    pageHome?.classList.toggle("is-wide-stage", nextChapter >= 1 && nextChapter <= 3);
    if (heroContainer) {
      (heroContainer as HTMLElement & { inert: boolean }).inert = scrolledAway;
    }

    for (const panel of homeChapterPanels) {
      const idx = Number(panel.dataset.chapter || "0");
      const isCurrent = idx === nextChapter;
      panel.classList.toggle("is-active", isCurrent);
      panel.classList.toggle("is-past", idx < nextChapter);
      panel.classList.toggle("is-upcoming", idx > nextChapter);
      (panel as HTMLElement & { inert: boolean }).inert = !isCurrent;
    }

    for (const dot of homeRailDots) {
      const idx = Number(dot.dataset.chapterTarget || "0");
      const active = idx === nextChapter;
      dot.classList.toggle("is-active", active);
      if (active) dot.setAttribute("aria-current", "true");
      else dot.removeAttribute("aria-current");
    }

    if (nextChapter === 4) {
      if (chapterChanged) homeWordmark?.rebuild();
      homeWordmark?.start();
    } else {
      homeWordmark?.stop();
    }
  };

  const scrollToHomeChapter = (idx: number): void => {
    const count = Math.max(1, homeChapterPanels.length);
    const clamped = Math.max(0, Math.min(count - 1, idx));
    const totalScrollable = Math.max(
      1,
      (homeScrollTrack?.offsetHeight || document.documentElement.scrollHeight) - window.innerHeight
    );
    const centerFraction = (clamped + 0.12) / count;
    const targetY = clamped === 0 ? 0 : Math.round(centerFraction * totalScrollable);
    window.scrollTo({ top: targetY, behavior: "smooth" });
  };

  const syncEnginePause = (): void => {
    engine.setPaused(activePage !== "home" || modalOpen);
  };

  const syncObstacles = (): void => {
    if (activePage !== "home") {
      engine.setObstacles([]);
      return;
    }
    engine.setObstacles(measureHeroObstacles(canvas));
  };

  const unmountActiveWorkspace = (): void => {
    workspaceMountToken += 1;
    if (unmountWorkspace) {
      unmountWorkspace();
      unmountWorkspace = null;
    }
  };

  let workspacePrefetched = false;
  const prefetchWorkspace = (): void => {
    if (workspacePrefetched) return;
    workspacePrefetched = true;
    void import("./workspace/mount-workspace.tsx");
  };
  document.addEventListener(
    "pointerenter",
    (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("#hero-create, #hero-explore, #dash-create-private, #dash-create-public, .planet-card")) {
        prefetchWorkspace();
      }
    },
    { capture: true, passive: true }
  );

  const mountWorkspaceForSlug = async (slug: string): Promise<void> => {
    if (!workspaceRoot) return;
    unmountActiveWorkspace();
    const myToken = workspaceMountToken;

    purgeExpiredEphemeralPlanets();
    if (wasPlanetLocallyExpired(slug)) {
      let aliveOnServer = false;
      try {
        const res = await fetch(`/api/planets/${encodeURIComponent(slug)}/alive`);
        if (res.ok) {
          const data = (await res.json()) as { alive?: boolean };
          aliveOnServer = Boolean(data.alive);
        }
      } catch {
        aliveOnServer = false;
      }
      if (myToken !== workspaceMountToken || activePage !== "workspace") return;
      if (!aliveOnServer) {
        deletePlanetIndexedDb(slug);
        workspaceRoot.innerHTML = "";
        const wrap = document.createElement("div");
        wrap.className = "ws-expired-screen";
        const card = document.createElement("div");
        card.className = "ws-expired-card";
        const badge = document.createElement("div");
        badge.className = "ws-expired-badge";
        badge.textContent = `EPHEMERAL PLANET · ${slug.toUpperCase()}`;
        const h2 = document.createElement("h2");
        h2.textContent = "This ephemeral Planet has expired";
        const p = document.createElement("p");
        p.textContent =
          "Empty ephemeral rooms are automatically purged after 15 minutes of inactivity and cleared from local cache.";
        const actions = document.createElement("div");
        actions.className = "ws-expired-actions";
        const freshBtn = document.createElement("button");
        freshBtn.type = "button";
        freshBtn.className = "btn btn-primary btn-sm";
        freshBtn.textContent = "Create a new Planet";
        freshBtn.addEventListener("click", () => navigate("dashboard", true));
        const homeBtn = document.createElement("button");
        homeBtn.type = "button";
        homeBtn.className = "btn btn-secondary btn-sm";
        homeBtn.textContent = "Back to ORBIT";
        homeBtn.addEventListener("click", () => navigate("home", true));
        actions.append(freshBtn, homeBtn);
        card.append(badge, h2, p, actions);
        wrap.append(card);
        workspaceRoot.append(wrap);
        return;
      }
    }

    const planet = ensurePlanetForSlug(slug, getSignedInUser());

    // Dynamically import the React + Yjs + Tiptap + Excalidraw workspace bundle ONLY here
    const mod = await import("./workspace/mount-workspace.tsx");
    if (myToken !== workspaceMountToken || activePage !== "workspace") return;

    unmountWorkspace = mod.mountPlanetWorkspace(workspaceRoot, {
      planet,
      signedInUser: getSignedInUser(),
      onExitHome: () => navigate("home", true),
      onOpenDashboard: () => navigate("dashboard", true),
      onSwitchPlanet: (nextSlug) => navigate("workspace", true, nextSlug),
      onAuthUpdated: (handle) => {
        try {
          localStorage.setItem(AUTH_STORAGE_KEY, handle);
        } catch {
          // ignore
        }
        renderAuthSlots();
        onAuthChange?.(true);
      },
    });
  };

  const applyExploreFilters = (): void => {
    if (!planetsGrid) return;
    const cards = Array.from(planetsGrid.querySelectorAll<HTMLElement>(".planet-card[data-category]"));
    const q = (exploreSearch?.value || "").trim().toLowerCase();
    let visibleCount = 0;

    for (const card of cards) {
      const cat = (card.dataset.category || "").toLowerCase();
      const group = (card.dataset.categoryGroup || "").toLowerCase();
      const st = card.dataset.status || "";
      const text = (card.textContent || "").toLowerCase();
      const matchCat =
        activeCategory === "all" ||
        group === activeCategory.toLowerCase() ||
        cat === activeCategory.toLowerCase();
      const matchStatus = activeStatus === "all" || st === activeStatus;
      const matchQuery = !q || text.includes(q);
      const show = matchCat && matchStatus && matchQuery;
      card.hidden = !show;
      if (show) visibleCount++;
    }

    if (exploreEmpty) exploreEmpty.hidden = visibleCount > 0;
  };

  const renderUserPublishedIntoExplore = (): void => {
    if (!planetsGrid) return;
    for (const el of Array.from(planetsGrid.querySelectorAll("[data-dynamic-explore]"))) {
      el.remove();
    }

    const userPubs = listPublicPlanets().filter(
      (p) => !CURATED_SEED_SLUGS.has(p.slug) && p.published
    );
    const statPlanetsEl = document.getElementById("explore-stat-planets");
    const statOrbitingEl = document.getElementById("explore-stat-orbiting");
    const totalOrbiting = userPubs.reduce(
      (sum, p) => sum + (p.published?.mode === "live" ? Math.max(0, p.activeCount || 0) : 0),
      0
    );
    if (statPlanetsEl) statPlanetsEl.textContent = String(userPubs.length);
    if (statOrbitingEl) statOrbitingEl.textContent = String(totalOrbiting);

    // Dynamically append filter pills for any live custom categories
    if (exploreCatFilters) {
      for (const el of Array.from(exploreCatFilters.querySelectorAll("[data-dynamic-cat-filter]"))) {
        el.remove();
      }
      const seenCustom = new Set<string>();
      for (const p of userPubs) {
        if (!isPremadeCategory(p.category)) {
          const key = p.category.toLowerCase();
          if (!seenCustom.has(key)) {
            seenCustom.add(key);
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `filter-btn ${activeCategory.toLowerCase() === key ? "is-active" : ""}`;
            btn.dataset.filter = p.category;
            btn.setAttribute("data-dynamic-cat-filter", "true");
            btn.setAttribute("aria-pressed", String(activeCategory.toLowerCase() === key));
            btn.textContent = formatCategoryLabel(p.category);
            exploreCatFilters.append(btn);
          }
        }
      }
    }

    for (const p of userPubs) {
      const pub = p.published!;
      const card = document.createElement("article");
      card.className = "planet-card";
      card.dataset.category = p.category;
      card.dataset.categoryGroup = getCategoryGroup(p.category);
      card.dataset.status = pub.mode === "live" ? "live" : "snapshot";
      card.setAttribute("data-dynamic-explore", "true");

      const top = document.createElement("div");
      top.className = "planet-card-top";
      const cat = document.createElement("span");
      cat.className = "planet-cat";
      cat.textContent = formatCategoryLabel(p.category).toUpperCase();
      const state = document.createElement("span");
      state.className = "planet-state";
      if (pub.mode === "live") {
        const dot = document.createElement("span");
        dot.className = "status-dot is-live";
        dot.setAttribute("aria-hidden", "true");
        state.append(dot, ` LIVE · ${Math.max(0, p.activeCount || 0)} ORBITING`);
      } else {
        state.textContent = "SNAPSHOT";
      }
      top.append(cat, state);

      const title = document.createElement("h2");
      title.className = "planet-name";
      title.textContent = p.title;
      const sum = document.createElement("p");
      sum.className = "planet-summary";
      sum.textContent = pub.summary;

      const footer = document.createElement("div");
      footer.className = "planet-card-footer";
      const badges = document.createElement("div");
      badges.className = "planet-badges";
      for (const b of pub.badges) {
        const sp = document.createElement("span");
        sp.className = "artefact-badge";
        sp.textContent = b;
        badges.append(sp);
      }

      const actions = document.createElement("div");
      actions.className = "planet-card-actions";
      if (p.ownerHandle && !p.ownerHandle.includes("·")) {
        const hostBtn = document.createElement("button");
        hostBtn.type = "button";
        hostBtn.className = "card-report-btn";
        hostBtn.textContent = `@${p.ownerHandle}`;
        hostBtn.title = `View @${p.ownerHandle}'s public Planets`;
        hostBtn.addEventListener("click", () => navigate("profile", true, p.ownerHandle!));
        actions.append(hostBtn);
      }

      const rBtn = document.createElement("button");
      rBtn.type = "button";
      rBtn.className = "card-report-btn";
      rBtn.textContent = "Report";
      rBtn.addEventListener("click", () => openReportModal(p.slug));

      const joinBtn = document.createElement("button");
      joinBtn.type = "button";
      joinBtn.className = "card-action-btn";
      joinBtn.textContent = pub.mode === "live" ? "Open Planet →" : "Preview Snapshot →";
      joinBtn.addEventListener("click", () => navigate("workspace", true, p.slug));

      actions.append(rBtn, joinBtn);
      footer.append(badges, actions);
      card.append(top, title, sum, footer);
      planetsGrid.prepend(card);
    }
    applyExploreFilters();
  };

  const formatRelativeTime = (ts: number): string => {
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff / 60_000);
    if (min < 1) return "Just now";
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.floor(hr / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };

  const makeArrowSvg = (): SVGSVGElement => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "13");
    svg.setAttribute("height", "13");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M5 12h14M13 6l6 6-6 6");
    svg.append(path);
    return svg;
  };

  const renderDashboard = (): void => {
    if (!dashboardGrid || !dashboardEmpty) return;
    const user = getSignedInUser();
    const ident = getLocalIdentity();
    // Guest privacy rule: when not signed in, show NO previous or private Planets
    const allUser = user ? listUserPlanets(user) : [];

    const activeCount = allUser.filter((p) => !p.archived).length;
    const persistentCount = allUser.filter((p) => !p.archived && p.lifecycle === "persistent").length;
    const ephemeralCount = allUser.filter((p) => !p.archived && p.lifecycle === "ephemeral").length;
    const publishedCount = allUser.filter((p) => !p.archived && Boolean(p.published)).length;
    const archivedCount = allUser.filter((p) => p.archived).length;

    if (dashCallsignValue) {
      dashCallsignValue.textContent = ident.callsign;
    }
    if (dashPrivateBadge) {
      dashPrivateBadge.textContent = user ? "Private · Saved" : "Ephemeral · No sign-in";
    }
    if (dashIdentityNote) {
      dashIdentityNote.textContent = user
        ? "Persistent and local rooms synced to this browser with your Orbit handle."
        : "Launch an ephemeral Private or Public Planet below without signing in, or sign in to view previous rooms.";
    }

    if (dashKpiActive) dashKpiActive.textContent = String(activeCount);
    if (dashKpiPersistent) dashKpiPersistent.textContent = String(persistentCount);
    if (dashKpiPublished) dashKpiPublished.textContent = String(publishedCount);
    if (dashKpiEphemeral) dashKpiEphemeral.textContent = String(ephemeralCount);

    if (dashCountAll) dashCountAll.textContent = String(activeCount);
    if (dashCountPersistent) dashCountPersistent.textContent = String(persistentCount);
    if (dashCountEphemeral) dashCountEphemeral.textContent = String(ephemeralCount);
    if (dashCountPublished) dashCountPublished.textContent = String(publishedCount);
    if (dashCountArchived) dashCountArchived.textContent = String(archivedCount);

    const q = dashQuery.trim().toLowerCase();
    const filtered = allUser
      .filter((p) => {
        if (dashFilter === "archived") return p.archived;
        if (p.archived) return false;
        if (dashFilter === "persistent") return p.lifecycle === "persistent";
        if (dashFilter === "ephemeral") return p.lifecycle === "ephemeral";
        if (dashFilter === "published") return Boolean(p.published);
        return true;
      })
      .filter((p) => {
        if (!q) return true;
        return (
          p.title.toLowerCase().includes(q) ||
          p.slug.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (dashSortMode === "name") return a.title.localeCompare(b.title);
        return b.updatedAt - a.updatedAt;
      });

    dashboardGrid.replaceChildren();
    dashboardEmpty.hidden = filtered.length > 0;
    if (filtered.length === 0) {
      if (!user) {
        if (dashEmptyTitle) dashEmptyTitle.textContent = "Sign in to see your Planets";
        if (dashEmptyDesc) {
          dashEmptyDesc.textContent =
            "Previous and private Planets stay hidden while signed out. Launch a Private or Public Planet above or sign in to view saved rooms.";
        }
        if (dashEmptyAction) dashEmptyAction.textContent = "Sign in";
      } else {
        const hasAnyAtAll = allUser.length > 0;
        if (dashEmptyTitle) {
          dashEmptyTitle.textContent = hasAnyAtAll
            ? "No Planets match these filters"
            : "No Planets created yet";
        }
        if (dashEmptyDesc) {
          dashEmptyDesc.textContent = hasAnyAtAll
            ? "Clear the search query or switch workspace tabs to inspect other rooms."
            : "Launch a Private or Public Planet above or import a .orbit snapshot to get started.";
        }
        if (dashEmptyAction) {
          dashEmptyAction.textContent = hasAnyAtAll ? "Reset filters" : "Create Private Planet";
        }
      }
    }

    for (const p of filtered) {
      const card = document.createElement("article");
      card.className = "dash-card";

      const top = document.createElement("div");
      top.className = "dash-card-top";

      const flags = document.createElement("div");
      flags.className = "dash-card-flags";

      const lifeFlag = document.createElement("span");
      lifeFlag.className = "dash-flag";
      lifeFlag.textContent = p.lifecycle === "persistent" ? "Saved" : "Ephemeral";
      flags.append(lifeFlag);

      const visFlag = document.createElement("span");
      visFlag.className = "dash-flag";
      visFlag.textContent =
        p.visibility === "public"
          ? "Public"
          : p.visibility === "private"
            ? "Private"
            : "Unlisted";
      flags.append(visFlag);

      if (p.published) {
        const pubFlag = document.createElement("span");
        pubFlag.className = p.published.mode === "live" ? "dash-flag is-live" : "dash-flag is-cobalt";
        if (p.published.mode === "live") {
          const dot = document.createElement("span");
          dot.className = "status-dot is-live";
          dot.setAttribute("aria-hidden", "true");
          pubFlag.append(dot, "Live");
        } else {
          pubFlag.textContent = "Snapshot";
        }
        flags.append(pubFlag);
      }

      if (p.archived) {
        const archFlag = document.createElement("span");
        archFlag.className = "dash-flag is-archived";
        archFlag.textContent = "Archived";
        flags.append(archFlag);
      }

      const time = document.createElement("time");
      time.className = "dash-card-time";
      time.dateTime = new Date(p.updatedAt).toISOString();
      time.title = new Date(p.updatedAt).toLocaleString();
      time.textContent = formatRelativeTime(p.updatedAt);

      top.append(flags, time);

      const head = document.createElement("div");
      head.className = "dash-card-head";
      const title = document.createElement("h3");
      title.className = "dash-card-title";
      title.textContent = p.title;
      const slugPath = document.createElement("span");
      slugPath.className = "dash-card-slug";
      slugPath.textContent = `/p/${p.slug}`;
      head.append(title, slugPath);

      const desc = document.createElement("p");
      desc.className = "dash-card-desc";
      desc.textContent = p.description;

      const meta = document.createElement("div");
      meta.className = "dash-card-meta";
      const tags: string[] = [p.category, "Doc", "Board"];
      if (p.persistChat) tags.push("Saved chat");
      if (p.passcode) tags.push("Passcode");
      if (p.knockGate) tags.push("Knock gate");
      for (const t of tags) {
        const el = document.createElement("span");
        el.className = "dash-meta-tag";
        el.textContent = t;
        meta.append(el);
      }

      const footer = document.createElement("div");
      footer.className = "dash-card-footer";

      const actions = document.createElement("div");
      actions.className = "dash-card-actions";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "dash-action-ghost";
      copyBtn.textContent = "Copy invite";
      copyBtn.addEventListener("click", async () => {
        const inviteUrl = `${window.location.origin}/p/${p.slug}?invite=${p.inviteToken}`;
        try {
          await navigator.clipboard.writeText(inviteUrl);
          copyBtn.textContent = "Copied";
          copyBtn.classList.add("is-copied");
          window.setTimeout(() => {
            copyBtn.textContent = "Copy invite";
            copyBtn.classList.remove("is-copied");
          }, 1600);
        } catch {
          copyBtn.textContent = "Ready";
        }
      });

      const archBtn = document.createElement("button");
      archBtn.type = "button";
      archBtn.className = "dash-action-ghost";
      archBtn.textContent = p.archived ? "Restore" : "Archive";
      archBtn.addEventListener("click", () => {
        pendingDeleteSlug = null;
        upsertPlanet({ ...p, archived: !p.archived });
        renderDashboard();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      const isConfirming = pendingDeleteSlug === p.slug;
      delBtn.className = `dash-action-danger${isConfirming ? " is-confirming" : ""}`;
      delBtn.textContent = isConfirming ? "Confirm delete" : "Delete";
      delBtn.addEventListener("click", () => {
        if (pendingDeleteSlug !== p.slug) {
          pendingDeleteSlug = p.slug;
          renderDashboard();
          return;
        }
        pendingDeleteSlug = null;
        deletePlanet(p.slug);
        renderDashboard();
      });

      actions.append(copyBtn, archBtn, delBtn);

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "dash-open-btn";
      const openLbl = document.createElement("span");
      openLbl.textContent = "Open";
      openBtn.append(openLbl, makeArrowSvg());
      openBtn.addEventListener("click", () => navigate("workspace", true, p.slug));

      footer.append(actions, openBtn);
      card.append(top, head, desc, meta, footer);
      dashboardGrid.append(card);
    }
  };

  const setAuthFeedback = (message: string, isError = false): void => {
    if (!authFeedback) return;
    authFeedback.textContent = message;
    authFeedback.classList.toggle("is-error", isError);
  };

  const setAuthMode = (mode: "signin" | "register"): void => {
    authMode = mode;
    const isReg = mode === "register";
    for (const tab of authTabs) {
      const active = tab.dataset.authTab === mode;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    }
    if (authTitle) {
      authTitle.textContent = isReg ? "Create your Orbit identity." : "Welcome back to Orbit.";
    }
    if (authSubtitle) {
      authSubtitle.textContent = isReg
        ? "Pick a unique @username to persist Planets, add friends, and create teams."
        : "Sign in with Google, GitHub, Twitter, or your email/@username and password.";
    }
    if (authIdentifierLabel) {
      authIdentifierLabel.textContent = isReg ? "EMAIL" : "EMAIL OR @USERNAME";
    }
    if (authEmail) {
      authEmail.type = isReg ? "email" : "text";
      authEmail.autocomplete = isReg ? "email" : "username";
      authEmail.placeholder = isReg ? "you@domain.com" : "you@domain.com or @username";
    }
    if (authRegisterFields) authRegisterFields.hidden = !isReg;
    if (authConfirmWrap) authConfirmWrap.hidden = !isReg;
    if (authPassword) {
      authPassword.autocomplete = isReg ? "new-password" : "current-password";
    }
    if (authSubmitBtn) {
      authSubmitBtn.textContent = isReg ? "Create account" : "Sign in";
    }
    if (authGuestNote) authGuestNote.hidden = isReg;
    setAuthFeedback("");
  };

  const openAuthPage = (mode: "signin" | "register" = "signin"): void => {
    if (activePage !== "signin") {
      returnPage = activePage;
    }
    setAuthMode(mode);
    navigate("signin", true);
  };

  const closeAllAuthDropdowns = (): void => {
    for (const menu of Array.from(document.querySelectorAll<HTMLElement>(".auth-dropdown"))) {
      menu.hidden = true;
    }
    for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>(".auth-avatar-btn"))) {
      btn.setAttribute("aria-expanded", "false");
    }
  };

  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest?.(".auth-avatar-menu-wrap")) {
      closeAllAuthDropdowns();
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllAuthDropdowns();
  });

  let accountCtrl: ReturnType<typeof createAccountController>;

  const openAccountPage = (tab: AccountTab = "profile"): void => {
    pendingAccountTab = tab;
    navigate("account", true);
  };

  const completeSignIn = (preferAccount = false): void => {
    renderAuthSlots();
    onAuthChange?.(true);
    const dest: AppPage =
      preferAccount || returnPage === "signin" || returnPage === "home"
        ? "account"
        : returnPage;
    navigate(dest, true, dest === "workspace" ? activeSlug : dest === "profile" ? activeProfileUsername : undefined);
  };

  const renderAuthSlots = (): void => {
    const cached = getCachedAuthUser();
    const fallbackHandle = getSignedInUser();
    for (const slot of authSlots) {
      slot.replaceChildren();
      if (cached || fallbackHandle) {
        const displayUser = cached || {
          username: fallbackHandle!,
          displayName: fallbackHandle!,
          avatarUrl: "",
        };

        const wrap = document.createElement("div");
        wrap.className = "auth-avatar-menu-wrap";

        const avatarBtn = document.createElement("button");
        avatarBtn.type = "button";
        avatarBtn.className = "auth-avatar-btn";
        avatarBtn.setAttribute("aria-haspopup", "menu");
        avatarBtn.setAttribute("aria-expanded", "false");
        avatarBtn.setAttribute("aria-label", `Account menu for @${displayUser.username}`);
        avatarBtn.title = `${displayUser.displayName} (@${displayUser.username})`;
        avatarBtn.append(buildAvatarNode(displayUser, "is-sm"));

        const menu = document.createElement("div");
        menu.className = "auth-dropdown";
        menu.setAttribute("role", "menu");
        menu.hidden = true;

        const head = document.createElement("div");
        head.className = "auth-dropdown-head";
        head.append(buildAvatarNode(displayUser, "is-md"));
        const headText = document.createElement("div");
        headText.className = "auth-dropdown-identity";
        const nameEl = document.createElement("strong");
        nameEl.textContent = displayUser.displayName || displayUser.username;
        const handleEl = document.createElement("span");
        handleEl.textContent = `@${displayUser.username}`;
        headText.append(nameEl, handleEl);
        head.append(headText);

        const mkItem = (label: string, onClick: () => void, danger = false): HTMLButtonElement => {
          const item = document.createElement("button");
          item.type = "button";
          item.className = `auth-dropdown-item${danger ? " is-danger" : ""}`;
          item.setAttribute("role", "menuitem");
          item.textContent = label;
          item.addEventListener("click", () => {
            closeAllAuthDropdowns();
            onClick();
          });
          return item;
        };

        const div1 = document.createElement("div");
        div1.className = "auth-dropdown-divider";
        const div2 = document.createElement("div");
        div2.className = "auth-dropdown-divider";

        menu.append(
          head,
          div1,
          mkItem("Account & Settings", () => openAccountPage("profile")),
          mkItem("Friends", () => openAccountPage("friends")),
          mkItem("Teams", () => openAccountPage("teams")),
          mkItem("Public Profile", () => navigate("profile", true, displayUser.username)),
          mkItem("Your Planets", () => navigate("dashboard", true)),
          div2,
          mkItem(
            "Sign out",
            () => {
              void logoutAccount().then(() => {
                renderAuthSlots();
                onAuthChange?.(false);
                if (activePage === "dashboard") renderDashboard();
                if (activePage === "account") accountCtrl.renderAccountPage("profile");
                if (activePage === "profile" && activeProfileUsername) {
                  accountCtrl.renderPublicProfilePage(activeProfileUsername);
                }
                syncObstacles();
              });
            },
            true
          )
        );

        avatarBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const willOpen = menu.hidden;
          closeAllAuthDropdowns();
          menu.hidden = !willOpen;
          avatarBtn.setAttribute("aria-expanded", String(willOpen));
        });

        wrap.append(avatarBtn, menu);
        slot.append(wrap);
      } else {
        const inBtn = document.createElement("button");
        inBtn.type = "button";
        inBtn.className =
          slot.dataset.authStyle === "cobalt"
            ? "btn btn-blue auth-btn-blue"
            : "auth-btn";
        inBtn.textContent = "Sign in";
        inBtn.addEventListener("click", () => openAuthPage("signin"));
        slot.append(inBtn);
      }
    }
    if (activePage === "home") {
      syncObstacles();
    }
  };

  const navigate = (nextPage: AppPage, pushHistory = true, slug?: string): void => {
    closeAllAuthDropdowns();
    if (nextPage === "signin" && activePage !== "signin") {
      returnPage = activePage;
    }
    if (activePage === "workspace" && nextPage !== "workspace") {
      unmountActiveWorkspace();
    }

    const resolvedPage: AppPage = nextPage === "learn" ? "home" : nextPage;
    activePage = resolvedPage;
    activeSlug = resolvedPage === "workspace" ? slug || activeSlug || randomPlanetSlug() : undefined;
    if (resolvedPage === "profile") {
      activeProfileUsername = (slug || activeProfileUsername || getSignedInUser() || "").replace(/^@+/, "").toLowerCase();
    }
    html.dataset.page = resolvedPage;

    if (pageHome) pageHome.hidden = resolvedPage !== "home";
    if (pageExplore) pageExplore.hidden = resolvedPage !== "explore";
    if (pageSignin) pageSignin.hidden = resolvedPage !== "signin";
    if (pageDashboard) pageDashboard.hidden = resolvedPage !== "dashboard";
    if (pageAccount) pageAccount.hidden = resolvedPage !== "account";
    if (pageUserProfile) pageUserProfile.hidden = resolvedPage !== "profile";
    if (pageWorkspace) pageWorkspace.hidden = resolvedPage !== "workspace";

    if (pushHistory) {
      const targetPath =
        resolvedPage === "home"
          ? "/"
          : resolvedPage === "workspace"
            ? `/p/${activeSlug}`
            : resolvedPage === "profile"
              ? `/u/${encodeURIComponent(activeProfileUsername || "orbit")}`
              : `/${resolvedPage}`;
      if (window.location.pathname !== targetPath) {
        window.history.pushState(
          { page: resolvedPage, slug: activeSlug, username: activeProfileUsername },
          "",
          targetPath
        );
      }
    }

    if (nextPage === "learn") {
      syncEnginePause();
      requestAnimationFrame(() => {
        engine.resize();
        syncObstacles();
        scrollToHomeChapter(1);
      });
      return;
    }

    window.scrollTo(0, 0);
    syncEnginePause();

    if (resolvedPage === "home") {
      requestAnimationFrame(() => {
        engine.resize();
        syncObstacles();
        syncHomeChapters();
      });
    } else {
      engine.setObstacles([]);
      homeWordmark?.stop();
      if (resolvedPage === "explore") {
        renderUserPublishedIntoExplore();
        void refreshPublicPlanetsFromServer().then(() => {
          if (activePage === "explore") renderUserPublishedIntoExplore();
        });
      }
      if (resolvedPage === "dashboard") renderDashboard();
      if (resolvedPage === "account") accountCtrl.renderAccountPage(pendingAccountTab);
      if (resolvedPage === "profile" && activeProfileUsername) {
        accountCtrl.renderPublicProfilePage(activeProfileUsername);
      }
      if (resolvedPage === "workspace" && activeSlug) {
        void mountWorkspaceForSlug(activeSlug);
      }
    }
  };

  accountCtrl = createAccountController({
    onNavigateProfile: (username) => navigate("profile", true, username),
    onOpenAccount: (tab = "profile") => openAccountPage(tab),
    onOpenPlanet: (slug) => navigate("workspace", true, slug),
    onOpenSignIn: () => openAuthPage("signin"),
    onSpawnTeamPlanet: ({ title, description }) =>
      spawnInstantPlanet({ title, description, visibility: "private" }),
    onUserUpdated: () => {
      renderAuthSlots();
      onAuthChange?.(isUserSignedIn());
    },
  });

  const spawnInstantPlanet = (opts?: {
    title?: string;
    description?: string;
    visibility?: PlanetVisibility;
    category?: PlanetRecord["category"];
    starter?: PlanetStarterData;
  }): void => {
    const created = createPlanet({
      title: opts?.title,
      description: opts?.description,
      visibility: opts?.visibility || "unlisted",
      category: opts?.category,
      ownerHandle: getSignedInUser(),
      starter: opts?.starter,
    });
    navigate("workspace", true, created.slug);
  };

  const readDashCreateDraft = () => {
    const title = dashNewTitle?.value.trim() || undefined;
    const description = dashNewAbout?.value.trim() || undefined;
    const rawCat = dashNewCategory?.value.trim() || "engineering";
    const category = sanitizeCategory(rawCat);
    if (dashNewTitle) dashNewTitle.value = "";
    if (dashNewAbout) dashNewAbout.value = "";
    dashCatSelected = "engineering";
    dashCatFiltering = false;
    if (dashNewCategory) dashNewCategory.value = "Engineering";
    setDashCatOpen(false);
    renderDashCatPopover();
    return { title, description, category };
  };

  dashCreatePrivateBtn?.addEventListener("click", () => {
    spawnInstantPlanet({ ...readDashCreateDraft(), visibility: "private" });
  });

  dashCreatePublicBtn?.addEventListener("click", () => {
    spawnInstantPlanet({ ...readDashCreateDraft(), visibility: "public" });
  });

  dashCallsignBtn?.addEventListener("click", () => {
    if (!dashCallsignForm || !dashCallsignInput) return;
    dashCallsignInput.value = getLocalIdentity().callsign;
    dashCallsignBtn.hidden = true;
    dashCallsignForm.hidden = false;
    dashCallsignInput.focus();
    dashCallsignInput.select();
  });

  dashCallsignCancel?.addEventListener("click", () => {
    if (dashCallsignForm) dashCallsignForm.hidden = true;
    if (dashCallsignBtn) dashCallsignBtn.hidden = false;
  });

  dashCallsignForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (dashCallsignInput?.value.trim()) {
      updateLocalCallsign(dashCallsignInput.value.trim());
    }
    if (dashCallsignForm) dashCallsignForm.hidden = true;
    if (dashCallsignBtn) dashCallsignBtn.hidden = false;
    renderDashboard();
  });

  for (const tab of dashFilterTabs) {
    tab.addEventListener("click", () => {
      const next = (tab.dataset.dashFilter || "all") as typeof dashFilter;
      dashFilter = next;
      pendingDeleteSlug = null;
      for (const t of dashFilterTabs) {
        const active = t === tab;
        t.classList.toggle("is-active", active);
        t.setAttribute("aria-selected", String(active));
      }
      renderDashboard();
    });
  }

  dashSearch?.addEventListener("input", () => {
    dashQuery = dashSearch.value;
    pendingDeleteSlug = null;
    renderDashboard();
  });

  dashSort?.addEventListener("change", () => {
    dashSortMode = dashSort.value === "name" ? "name" : "updated";
    renderDashboard();
  });

  dashWipeBtn?.addEventListener("click", () => {
    if (!pendingWipeConfirm) {
      pendingWipeConfirm = true;
      dashWipeBtn.textContent = "Confirm wipe?";
      dashWipeBtn.classList.add("is-confirming");
      window.setTimeout(() => {
        if (pendingWipeConfirm) {
          pendingWipeConfirm = false;
          dashWipeBtn.textContent = "Clear local data";
          dashWipeBtn.classList.remove("is-confirming");
        }
      }, 3200);
      return;
    }
    pendingWipeConfirm = false;
    dashWipeBtn.textContent = "Clear local data";
    dashWipeBtn.classList.remove("is-confirming");
    clearAllLocalOrbitData();
    renderAuthSlots();
    onAuthChange?.(false);
    renderDashboard();
  });

  dashEmptyAction?.addEventListener("click", () => {
    const user = getSignedInUser();
    if (!user) {
      openAuthPage("signin");
      return;
    }
    if (listUserPlanets(user).length === 0) {
      spawnInstantPlanet({ visibility: "private" });
      return;
    }
    dashFilter = "all";
    dashQuery = "";
    if (dashSearch) dashSearch.value = "";
    for (const t of dashFilterTabs) {
      const active = t.dataset.dashFilter === "all";
      t.classList.toggle("is-active", active);
      t.setAttribute("aria-selected", String(active));
    }
    renderDashboard();
  });

  const syncDashSearchExpanded = (): void => {
    if (!dashSearchWrap || !dashSearch) return;
    const active =
      document.activeElement === dashSearch || dashSearch.value.trim().length > 0;
    dashSearchWrap.classList.toggle("is-expanded", active);
  };

  dashSearchWrap?.addEventListener("click", () => {
    dashSearchWrap.classList.add("is-expanded");
    dashSearch?.focus();
  });

  dashSearch?.addEventListener("focus", syncDashSearchExpanded);
  dashSearch?.addEventListener("blur", syncDashSearchExpanded);
  dashSearch?.addEventListener("input", syncDashSearchExpanded);

  window.addEventListener("keydown", (e) => {
    if (activePage !== "dashboard" || modalOpen) return;
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA" || activeEl.tagName === "SELECT")
      ) {
        return;
      }
      e.preventDefault();
      dashSearchWrap?.classList.add("is-expanded");
      dashSearch?.focus();
    }
  });

  const importSnapshotAndOpen = async (file: File): Promise<void> => {
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as {
        planet?: { title?: string; category?: PlanetRecord["category"] };
        docMarkdown?: string;
      };
      const lines = (parsed.docMarkdown || "")
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = createPlanet({
        title: parsed.planet?.title || "Imported Planet",
        category: parsed.planet?.category || "engineering",
        ownerHandle: getSignedInUser(),
        starter: lines.length
          ? { docHeading: parsed.planet?.title || "Imported Notes", docParagraphs: lines, boardNodes: [] }
          : undefined,
      });
      closeModals();
      navigate("workspace", true, created.slug);
    } catch {
      // ignore invalid file
    }
  };

  // Route "Create a Planet" from landing into the intermediary Create / Dashboard hub
  heroCreateBtn?.addEventListener("click", () => {
    navigate("dashboard", true);
  });

  dashImportBtn?.addEventListener("click", () => dashImportFile?.click());
  dashImportFile?.addEventListener("change", () => {
    const f = dashImportFile.files?.[0];
    dashImportFile.value = "";
    if (f) void importSnapshotAndOpen(f);
  });

  homeSocialsToggle?.addEventListener("click", () => {
    if (!homeSocialsTray || !homeSocialsToggle) return;
    const isOpen = homeSocialsTray.classList.toggle("is-open");
    homeSocialsToggle.setAttribute("aria-expanded", String(isOpen));
    homeSocialsTray.setAttribute("aria-hidden", String(!isOpen));
    for (const link of homeSocialsTray.querySelectorAll<HTMLAnchorElement>("a")) {
      link.tabIndex = isOpen ? 0 : -1;
    }
  });

  for (const targetBtn of homeChapterTargets) {
    targetBtn.addEventListener("click", () => {
      const idx = Number(targetBtn.dataset.chapterTarget || "0");
      if (!Number.isNaN(idx)) scrollToHomeChapter(idx);
    });
  }

  window.addEventListener(
    "scroll",
    () => {
      if (activePage === "home") syncHomeChapters();
    },
    { passive: true }
  );

  for (const el of navTriggers) {
    el.addEventListener("click", (e) => {
      const target = el.dataset.navigate as AppPage | undefined;
      if (!target) return;
      e.preventDefault();
      navigate(target, true);
    });
  }

  window.addEventListener("popstate", () => {
    const resolved = resolveRouteFromLocation();
    if (resolved.page === "signin") {
      setAuthMode(resolveAuthModeFromLocation());
    }
    navigate(
      resolved.page,
      false,
      resolved.page === "profile" ? resolved.username : resolved.slug
    );
  });

  const previewChatToggle = document.getElementById("preview-chat-toggle") as HTMLButtonElement | null;
  const setPreviewLayout = (nextLayout: string): void => {
    if (!workspaceFrame) return;
    workspaceFrame.dataset.layout = nextLayout;
    for (const b of layoutButtons) {
      const active = b.dataset.layoutBtn === nextLayout;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    }
    const chatVisible = nextLayout === "command" || nextLayout === "custom";
    previewChatToggle?.classList.toggle("is-chat-live", chatVisible);
    previewChatToggle?.setAttribute("aria-pressed", String(chatVisible));
  };

  for (const btn of layoutButtons) {
    btn.addEventListener("click", () => {
      const nextLayout = btn.dataset.layoutBtn;
      if (nextLayout) setPreviewLayout(nextLayout);
    });
  }

  previewChatToggle?.addEventListener("click", () => {
    const cur = workspaceFrame?.dataset.layout || "command";
    setPreviewLayout(cur === "command" || cur === "custom" ? "split" : "command");
  });

  let micMuted = false;
  micBtn?.addEventListener("click", () => {
    micMuted = !micMuted;
    micBtn.textContent = micMuted ? "Muted" : "Mic On";
    micBtn.classList.toggle("is-muted", micMuted);
    micBtn.setAttribute("aria-pressed", String(micMuted));
  });

  let musicPlaying = true;
  musicBtn?.addEventListener("click", () => {
    musicPlaying = !musicPlaying;
    musicBtn.textContent = musicPlaying ? "Pause" : "Play";
    musicBtn.setAttribute("aria-pressed", String(musicPlaying));
    if (trackLabel) {
      trackLabel.textContent = musicPlaying
        ? "Lo-Fi Focus · Live Stream"
        : "Paused · Lo-Fi Focus";
    }
  });

  const previewDuckBtn = document.getElementById("preview-duck-btn") as HTMLButtonElement | null;
  previewDuckBtn?.addEventListener("click", () => {
    const next = previewDuckBtn.getAttribute("aria-pressed") !== "true";
    previewDuckBtn.setAttribute("aria-pressed", String(next));
    previewDuckBtn.classList.toggle("is-on", next);
  });

  // Unified Mutually-Exclusive Mini Rail Popovers (Hub, Visibility, Crew, Music, Share, Export, Import, Local)
  const previewRailBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-preview-rail]")
  );
  const previewRailPops = Array.from(
    document.querySelectorAll<HTMLElement>("[data-preview-pop]")
  );
  let activePreviewRailPop: string | null = null;

  const setActivePreviewPop = (key: string | null): void => {
    activePreviewRailPop = key;
    for (const pop of previewRailPops) {
      const open = pop.dataset.previewPop === key;
      if (!open && pop.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      pop.classList.toggle("is-open", open);
      pop.setAttribute("aria-hidden", String(!open));
      pop.inert = !open;
    }
    for (const btn of previewRailBtns) {
      const open = btn.dataset.previewRail === key;
      btn.classList.toggle("is-active", open);
      btn.setAttribute("aria-expanded", String(open));
    }
  };
  for (const pop of previewRailPops) {
    pop.inert = !pop.classList.contains("is-open");
  }

  for (const btn of previewRailBtns) {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.dataset.previewRail || null;
      setActivePreviewPop(activePreviewRailPop === key ? null : key);
    });
  }
  for (const closeBtn of document.querySelectorAll<HTMLButtonElement>("[data-preview-pop-close]")) {
    closeBtn.addEventListener("click", () => setActivePreviewPop(null));
  }
  document.addEventListener("pointerdown", (e) => {
    if (!activePreviewRailPop) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest("[data-preview-pop]") || t?.closest("[data-preview-rail]")) return;
    setActivePreviewPop(null);
  });

  // Visibility Toggle inside Preview Rail
  const previewVisBtn = document.getElementById("preview-rail-vis-btn");
  const previewVisLbl = document.getElementById("preview-rail-vis-lbl");
  const previewLocalMode = document.getElementById("preview-local-mode");
  const previewVisOpts = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-preview-set-vis]")
  );
  for (const opt of previewVisOpts) {
    opt.addEventListener("click", () => {
      const vis = opt.dataset.previewSetVis === "private" ? "private" : "public";
      for (const o of previewVisOpts) {
        o.classList.toggle("is-active", o === opt);
      }
      previewVisBtn?.classList.toggle("is-cobalt", vis === "public");
      if (previewVisLbl) previewVisLbl.textContent = vis === "public" ? "Public" : "Private";
      if (previewLocalMode) {
        previewLocalMode.textContent = vis === "public" ? "PUBLIC · EXPLORE" : "EPHEMERAL · PRIVATE";
      }
      setActivePreviewPop(null);
    });
  }

  // Crew quick toggles inside Preview Rail
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-preview-crew-mute]")) {
    btn.addEventListener("click", () => {
      const on = btn.classList.toggle("is-on");
      btn.textContent = on ? "Muted" : "Mute";
    });
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-preview-crew-view]")) {
    btn.addEventListener("click", () => {
      const on = btn.classList.toggle("is-on");
      btn.textContent = on ? "View Only" : "Can Edit";
    });
  }

  // Share Copy, Export & Import feedback inside Preview Rail
  const previewShareCopy = document.getElementById("preview-share-copy") as HTMLButtonElement | null;
  previewShareCopy?.addEventListener("click", () => {
    previewShareCopy.textContent = "Copied ✓";
    previewShareCopy.classList.add("is-on");
    window.setTimeout(() => {
      previewShareCopy.textContent = "Copy";
      previewShareCopy.classList.remove("is-on");
    }, 1500);
  });

  const previewExportStatus = document.getElementById("preview-export-status");
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-preview-export]")) {
    btn.addEventListener("click", () => {
      const ext = btn.dataset.previewExport || ".docx";
      if (previewExportStatus) previewExportStatus.textContent = `Prepared launch${ext} ✓`;
    });
  }

  const previewImportStatus = document.getElementById("preview-import-status");
  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-preview-import]")) {
    btn.addEventListener("click", () => {
      const ext = btn.dataset.previewImport || ".docx";
      if (previewImportStatus) previewImportStatus.textContent = `Ready to import ${ext} into room.`;
    });
  }

  // Interactive Document Preview Controls (Heading Style, B/I/U, Nebula AI, Checklist)
  const previewDocStyle = document.getElementById("preview-doc-style") as HTMLButtonElement | null;
  const previewDocHeading = document.getElementById("preview-doc-heading");
  const previewDocPara = document.getElementById("preview-doc-para");
  const previewDocNebula = document.getElementById("preview-doc-nebula") as HTMLButtonElement | null;
  const previewDocAiNote = document.getElementById("preview-doc-ai-note");
  const DOC_STYLES = [
    { label: "H1 ▾", size: "0.96rem", weight: "600" },
    { label: "H2 ▾", size: "0.86rem", weight: "600" },
    { label: "Text ▾", size: "0.8rem", weight: "500" },
  ];
  let docStyleIdx = 0;
  previewDocStyle?.addEventListener("click", () => {
    docStyleIdx = (docStyleIdx + 1) % DOC_STYLES.length;
    const cur = DOC_STYLES[docStyleIdx];
    previewDocStyle.textContent = cur.label;
    if (previewDocHeading) {
      previewDocHeading.style.fontSize = cur.size;
      previewDocHeading.style.fontWeight = cur.weight;
    }
  });

  for (const fmtBtn of document.querySelectorAll<HTMLButtonElement>("[data-preview-fmt]")) {
    fmtBtn.addEventListener("click", () => {
      const active = fmtBtn.classList.toggle("is-active");
      fmtBtn.setAttribute("aria-pressed", String(active));
      const kind = fmtBtn.dataset.previewFmt;
      if (!previewDocPara) return;
      if (kind === "bold") previewDocPara.style.fontWeight = active ? "600" : "";
      if (kind === "italic") previewDocPara.style.fontStyle = active ? "italic" : "";
      if (kind === "underline") previewDocPara.style.textDecoration = active ? "underline" : "";
    });
  }

  previewDocNebula?.addEventListener("click", () => {
    const active = previewDocNebula.classList.toggle("is-active");
    previewDocNebula.setAttribute("aria-pressed", String(active));
    if (previewDocAiNote) previewDocAiNote.hidden = !active;
  });

  for (const chkBtn of document.querySelectorAll<HTMLButtonElement>("#preview-doc-checklist .ws-chk-btn")) {
    chkBtn.addEventListener("click", () => {
      const li = chkBtn.closest("li");
      const checked = li ? li.classList.toggle("is-checked") : false;
      chkBtn.setAttribute("aria-pressed", String(checked));
      const mark = chkBtn.querySelector(".chk");
      if (mark) mark.textContent = checked ? "✓" : "○";
    });
  }

  // Interactive Spatial Board Preview Controls (Dock Tools, Color Swatches, Google Font, Opacity, Zoom)
  const previewBoardTools = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-preview-tool]")
  );
  const previewBoardSvg = document.getElementById("preview-board-svg");
  const previewAccentNode = document.getElementById("preview-board-accent-node");
  const previewArrows = [
    document.getElementById("preview-board-arrow-1"),
    document.getElementById("preview-board-arrow-2"),
    document.getElementById("preview-board-arrow-3"),
  ];
  let boardAccentHex = "#2563eb";

  for (const tBtn of previewBoardTools) {
    tBtn.addEventListener("click", () => {
      for (const b of previewBoardTools) {
        const active = b === tBtn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
      const tool = tBtn.dataset.previewTool;
      if (previewAccentNode) {
        previewAccentNode.setAttribute("rx", tool === "rect" ? "14" : "6");
        previewAccentNode.setAttribute("stroke-width", tool === "pen" ? "2.4" : "1.5");
      }
      for (const ar of previewArrows) {
        if (!ar) continue;
        ar.setAttribute("stroke", tool === "arrow" ? boardAccentHex : "currentColor");
        ar.setAttribute("stroke-opacity", tool === "arrow" ? "0.95" : "0.55");
      }
    });
  }

  const previewSwatches = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-preview-swatch]")
  );
  for (const sw of previewSwatches) {
    sw.addEventListener("click", () => {
      for (const s of previewSwatches) s.classList.toggle("is-active", s === sw);
      const id = sw.dataset.previewSwatch;
      boardAccentHex = id === "rose" ? "#dc2626" : id === "ink" ? "currentColor" : "#2563eb";
      previewAccentNode?.setAttribute("stroke", boardAccentHex);
    });
  }

  const previewBoardFont = document.getElementById("preview-board-font") as HTMLButtonElement | null;
  const BOARD_PREVIEW_FONTS = [
    { label: "Inter ▾", family: "Inter, Geist, sans-serif" },
    { label: "Mono ▾", family: "JetBrains Mono, monospace" },
    { label: "Serif ▾", family: "Newsreader, Georgia, serif" },
    { label: "Michroma ▾", family: "Michroma, sans-serif" },
  ];
  let boardFontIdx = 0;
  previewBoardFont?.addEventListener("click", () => {
    boardFontIdx = (boardFontIdx + 1) % BOARD_PREVIEW_FONTS.length;
    const f = BOARD_PREVIEW_FONTS[boardFontIdx];
    previewBoardFont.textContent = f.label;
    for (const txt of document.querySelectorAll("#preview-board-svg .preview-board-txt")) {
      txt.setAttribute("font-family", f.family);
    }
  });

  const previewBoardOpacity = document.getElementById("preview-board-opacity") as HTMLButtonElement | null;
  const BOARD_OPACITIES = [100, 75, 45];
  let boardOpIdx = 0;
  previewBoardOpacity?.addEventListener("click", () => {
    boardOpIdx = (boardOpIdx + 1) % BOARD_OPACITIES.length;
    const pct = BOARD_OPACITIES[boardOpIdx];
    previewBoardOpacity.textContent = `${pct}%`;
    if (previewBoardSvg) previewBoardSvg.style.opacity = String(pct / 100);
  });

  const previewBoardZoom = document.getElementById("preview-board-zoom") as HTMLButtonElement | null;
  const BOARD_ZOOMS = [
    { label: "100% · Fit", scale: 1 },
    { label: "118% · Fit", scale: 1.12 },
    { label: "85% · Fit", scale: 0.88 },
  ];
  let boardZoomIdx = 0;
  previewBoardZoom?.addEventListener("click", () => {
    boardZoomIdx = (boardZoomIdx + 1) % BOARD_ZOOMS.length;
    const z = BOARD_ZOOMS[boardZoomIdx];
    previewBoardZoom.textContent = z.label;
    if (previewBoardSvg) previewBoardSvg.style.transform = `scale(${z.scale})`;
  });

  // Interactive Preview Room Chat Composer
  const previewChatForm = document.getElementById("preview-chat-form") as HTMLFormElement | null;
  const previewChatInput = document.getElementById("preview-chat-input") as HTMLInputElement | null;
  const previewChatFeed = document.getElementById("preview-chat-feed");
  previewChatForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = previewChatInput?.value.trim() || "";
    if (!text || !previewChatFeed) return;
    if (previewChatInput) previewChatInput.value = "";
    const msgEl = document.createElement("div");
    msgEl.className = "ws-msg";
    const meta = document.createElement("div");
    meta.className = "ws-msg-meta";
    meta.innerHTML = `<span>You</span><span>now</span>`;
    const p = document.createElement("p");
    p.textContent = text;
    msgEl.append(meta, p);
    previewChatFeed.appendChild(msgEl);
    previewChatFeed.scrollTop = previewChatFeed.scrollHeight;

    if (text.toLowerCase().includes("@nebula")) {
      window.setTimeout(() => {
        const aiEl = document.createElement("div");
        aiEl.className = "ws-msg is-ai-reply";
        aiEl.innerHTML = `<div class="ws-msg-meta"><span>NEBULA</span><span>now</span></div><div class="home-mini-thought">Thought for 0.6s</div><p>Got it — synced with your Document and Board preview.</p>`;
        previewChatFeed.appendChild(aiEl);
        previewChatFeed.scrollTop = previewChatFeed.scrollHeight;
      }, 320);
    }
  });

  const NEBULA_DEMO_DATA: Record<
    string,
    { time: string; thought: string; output: string; isDiagram?: boolean }
  > = {
    draw: {
      time: "Thought for 0.9s",
      thought:
        "Planning LR architecture graph (5 nodes, 5 edges) with edge-clipped arrows for Spatial Board...",
      output: "",
      isDiagram: true,
    },
    summary: {
      time: "Thought for 1.1s",
      thought:
        "Scanning Document (142 words), Spatial Board (3 nodes), and recent Room Chat from Maya...",
      output:
        "Product Launch Plan is ready for review: Browser CRDT notes, Spatial Board sync flow, and WebRTC voice checklist are aligned for Tuesday.",
    },
    spec: {
      time: "Thought for 1.4s",
      thought:
        "Reading Spatial Board shapes (Browser Tab -> Local CRDT -> P2P Sync) and matching Document tone...",
      output:
        "Draft Spec: Changes in any Browser Tab commit directly into a Local CRDT log and replicate peer-to-peer with automatic IndexedDB recovery.",
    },
    actions: {
      time: "Thought for 0.9s",
      thought:
        "Extracting unchecked tasks from Notes and open questions from Maya & Arjun in Room Chat...",
      output:
        "1. Finalize release notes export (.docx & .pdf). 2. Share invite link with QA crew. 3. Toggle Planet to Public after sign-off.",
    },
  };

  const nebulaDemoBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-nebula-demo]")
  );
  const nebulaDemoThinkToggle = document.getElementById(
    "nebula-demo-think-toggle"
  ) as HTMLButtonElement | null;
  const nebulaDemoTime = document.getElementById("nebula-demo-time");
  const nebulaDemoThought = document.getElementById("nebula-demo-thought");
  const nebulaDemoOutput = document.getElementById("nebula-demo-output");
  const nebulaDemoDiagram = document.getElementById("nebula-demo-diagram");

  for (const btn of nebulaDemoBtns) {
    btn.addEventListener("click", () => {
      const key = btn.dataset.nebulaDemo || "draw";
      const data = NEBULA_DEMO_DATA[key] || NEBULA_DEMO_DATA.draw;
      for (const b of nebulaDemoBtns) {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
      if (nebulaDemoTime) nebulaDemoTime.textContent = data.time;
      if (nebulaDemoThought) nebulaDemoThought.textContent = data.thought;
      if (nebulaDemoDiagram) nebulaDemoDiagram.hidden = !data.isDiagram;
      if (nebulaDemoOutput) {
        nebulaDemoOutput.hidden = Boolean(data.isDiagram);
        if (!data.isDiagram) nebulaDemoOutput.textContent = data.output;
      }
    });
  }

  nebulaDemoThinkToggle?.addEventListener("click", () => {
    const expanded = nebulaDemoThinkToggle.getAttribute("aria-expanded") !== "true";
    nebulaDemoThinkToggle.setAttribute("aria-expanded", String(expanded));
    if (nebulaDemoThought) nebulaDemoThought.hidden = !expanded;
  });

  const crewDemoToggles = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-crew-demo-toggle]")
  );
  for (const btn of crewDemoToggles) {
    btn.addEventListener("click", () => {
      const kind = btn.dataset.crewDemoToggle;
      if (kind === "view") {
        const next = btn.classList.toggle("is-view-only");
        btn.setAttribute("aria-pressed", String(next));
      } else {
        const next = btn.classList.toggle("is-restricted");
        btn.setAttribute("aria-pressed", String(next));
      }
    });
  }

  exploreCatFilters?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-filter]");
    if (!btn) return;
    activeCategory = btn.dataset.filter || "all";
    const allBtns = Array.from(exploreCatFilters.querySelectorAll<HTMLButtonElement>("[data-filter]"));
    for (const b of allBtns) {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    }
    applyExploreFilters();
  });

  for (const btn of statusButtons) {
    btn.addEventListener("click", () => {
      activeStatus = btn.dataset.statusFilter || "all";
      for (const b of statusButtons) {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
      applyExploreFilters();
    });
  }

  exploreSearch?.addEventListener("input", applyExploreFilters);

  const openReportModal = (slug: string): void => {
    if (!modalBackdrop || !modalReport) return;
    reportingSlug = slug;
    modalOpen = true;
    syncEnginePause();
    modalBackdrop.hidden = false;
    modalReport.hidden = false;
    if (reportFeedback) reportFeedback.textContent = "";
    if (reportNotes) reportNotes.value = "";
  };

  const closeModals = (): void => {
    if (!modalBackdrop) return;
    modalOpen = false;
    modalBackdrop.hidden = true;
    if (modalReport) modalReport.hidden = true;
    syncEnginePause();
  };

  for (const trigger of openModalButtons) {
    trigger.addEventListener("click", () => {
      if (trigger.dataset.openModal === "signin") {
        openAuthPage("signin");
      } else {
        navigate("dashboard", true);
      }
    });
  }

  if (planetsGrid) {
    planetsGrid.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const joinBtn = target.closest<HTMLElement>("[data-join-planet]");
      if (joinBtn?.dataset.joinPlanet) {
        navigate("workspace", true, joinBtn.dataset.joinPlanet);
        return;
      }
      const reportBtn = target.closest<HTMLElement>("[data-report-slug]");
      if (reportBtn?.dataset.reportSlug) {
        openReportModal(reportBtn.dataset.reportSlug);
      }
    });
  }

  for (const closer of closeModalButtons) {
    closer.addEventListener("click", closeModals);
  }

  modalBackdrop?.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) closeModals();
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modalOpen) closeModals();
  });

  reportForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!reportingSlug) return;
    reportPlanet(
      reportingSlug,
      reportCategory?.value || "spam",
      reportNotes?.value || ""
    );
    if (reportFeedback) {
      reportFeedback.textContent = "Report recorded for moderation review.";
    }
    window.setTimeout(closeModals, 900);
  });

  for (const tab of authTabs) {
    tab.addEventListener("click", () => {
      setAuthMode(tab.dataset.authTab === "register" ? "register" : "signin");
    });
  }

  for (const ssoBtn of ssoButtons) {
    ssoBtn.addEventListener("click", () => {
      const raw = ssoBtn.dataset.sso;
      const provider = raw === "google" || raw === "github" ? raw : "x";
      const providerName =
        provider === "google" ? "Google" : provider === "github" ? "GitHub" : "Twitter";

      for (const b of ssoButtons) b.disabled = true;
      setAuthFeedback(`Redirecting to ${providerName}...`);
      const nextTarget =
        returnPage === "workspace" && activeSlug
          ? `/p/${activeSlug}`
          : returnPage === "dashboard" || returnPage === "explore" || returnPage === "account"
            ? `/${returnPage}`
            : "/account";
      startOAuthFlow(provider, nextTarget);
    });
  }

  authForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const identifier = authEmail?.value.trim() || "";
    const password = authPassword?.value || "";
    const confirm = authConfirm?.value || "";
    const username = (authUsername?.value.trim() || "").replace(/^@+/, "").toLowerCase();
    const displayName = authDisplayName?.value.trim() || "";

    if (!identifier) {
      setAuthFeedback(
        authMode === "register"
          ? "Please enter a valid email address."
          : "Please enter your email or @username.",
        true
      );
      authEmail?.focus();
      return;
    }
    if (password.length < 8) {
      setAuthFeedback("Password must be at least 8 characters.", true);
      authPassword?.focus();
      return;
    }

    if (authMode === "register") {
      if (!identifier.includes("@")) {
        setAuthFeedback("Please enter a valid email address.", true);
        authEmail?.focus();
        return;
      }
      if (username && !/^[a-z][a-z0-9_]{2,23}$/.test(username)) {
        setAuthFeedback(
          "Username must be 3-24 characters starting with a letter (a-z, 0-9, _).",
          true
        );
        authUsername?.focus();
        return;
      }
      if (password !== confirm) {
        setAuthFeedback("Passwords do not match.", true);
        authConfirm?.focus();
        return;
      }
    }

    if (authSubmitBtn) authSubmitBtn.disabled = true;
    setAuthFeedback(authMode === "register" ? "Creating account..." : "Signing in...");
    try {
      if (authMode === "register") {
        await registerAccount({
          username,
          email: identifier,
          password,
          displayName: displayName || username || identifier.split("@")[0],
        });
      } else {
        await loginAccount({ identifier, password });
      }
      if (authPassword) authPassword.value = "";
      if (authConfirm) authConfirm.value = "";
      setAuthFeedback("");
      completeSignIn(authMode === "register");
    } catch (err) {
      setAuthFeedback(err instanceof Error ? err.message : "Authentication failed.", true);
    } finally {
      if (authSubmitBtn) authSubmitBtn.disabled = false;
    }
  });

  setAuthMode(authMode);

  const initParams = new URLSearchParams(window.location.search);
  const authErr = initParams.get("auth_error");
  if (authErr) {
    setAuthFeedback(authErr, true);
    initParams.delete("auth_error");
    const cleanSearch = initParams.toString();
    const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ""}`;
    window.history.replaceState(window.history.state, "", cleanUrl);
  }

  subscribeAuthUser(() => {
    renderAuthSlots();
    onAuthChange?.(isUserSignedIn());
    if (activePage === "dashboard") renderDashboard();
  });

  void hydrateAuthSession().then(() => {
    renderAuthSlots();
    onAuthChange?.(isUserSignedIn());
    if (activePage === "dashboard") renderDashboard();
    if (activePage === "account") accountCtrl.renderAccountPage(pendingAccountTab);
    if (activePage === "profile" && activeProfileUsername) {
      accountCtrl.renderPublicProfilePage(activeProfileUsername);
    }
  });

  window.addEventListener("resize", () => {
    requestAnimationFrame(() => {
      syncObstacles();
      if (activePage === "home") {
        syncHomeChapters();
        if (activeHomeChapter === 4 || window.innerWidth <= 860) {
          homeWordmark?.rebuild();
        }
      }
    });
  });
  void document.fonts?.ready.then(() => {
    syncObstacles();
    if (activePage === "home" && (activeHomeChapter === 4 || window.innerWidth <= 860)) {
      homeWordmark?.rebuild();
    }
  });

  renderAuthSlots();

  const SUN_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`;
  const MOON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;

  let lastSyncedTheme: OrbitTheme | null = null;

  const syncThemeButtons = (theme: OrbitTheme): void => {
    const isLight = theme === "light";
    const changed = lastSyncedTheme !== null && lastSyncedTheme !== theme;
    lastSyncedTheme = theme;
    const nextLabel = isLight ? "Switch to dark mode" : "Switch to light mode";
    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")) {
      btn.setAttribute("aria-label", nextLabel);
      btn.setAttribute("title", nextLabel);
      btn.setAttribute("aria-pressed", String(isLight));
      const iconHost = btn.querySelector<HTMLElement>(".theme-toggle-icon");
      if (iconHost) {
        iconHost.innerHTML = isLight ? MOON_SVG : SUN_SVG;
        if (changed) {
          iconHost.classList.remove("is-swapping");
          void iconHost.offsetWidth;
          iconHost.classList.add("is-swapping");
        }
      } else {
        btn.innerHTML = isLight ? MOON_SVG : SUN_SVG;
      }
    }
    if (activePage === "home") {
      homeWordmark?.rebuild();
    }
  };

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")) {
    btn.addEventListener("click", () => {
      toggleTheme();
    });
  }
  syncThemeButtons(getTheme());
  subscribeTheme(syncThemeButtons);

  navigate(activePage, false, activeSlug);

  return {
    getPage: () => activePage,
    navigate,
    syncObstacles,
  };
}
