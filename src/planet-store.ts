export type PlanetVisibility = "private" | "unlisted" | "public";
export type PlanetLifecycle = "ephemeral" | "persistent";
export type PlanetCategory = string;
export type PlanetCategoryGroupId = "corporate" | "tech" | "creative" | "academia";

export interface PlanetCategoryOption {
  id: string;
  label: string;
  group: PlanetCategoryGroupId;
}

export interface PlanetCategoryGroup {
  id: PlanetCategoryGroupId;
  label: string;
  shortLabel: string;
  categories: readonly PlanetCategoryOption[];
}

export const PLANET_CATEGORY_GROUPS: readonly PlanetCategoryGroup[] = [
  {
    id: "corporate",
    label: "Corporate & Business",
    shortLabel: "Corporate",
    categories: [
      { id: "product", label: "Product", group: "corporate" },
      { id: "strategy", label: "Strategy", group: "corporate" },
      { id: "marketing", label: "Marketing", group: "corporate" },
      { id: "finance", label: "Finance", group: "corporate" },
      { id: "operations", label: "Operations", group: "corporate" },
    ],
  },
  {
    id: "tech",
    label: "Engineering & Tech",
    shortLabel: "Tech",
    categories: [
      { id: "engineering", label: "Engineering", group: "tech" },
      { id: "ai-data", label: "AI & Data", group: "tech" },
      { id: "architecture", label: "Architecture", group: "tech" },
      { id: "devops", label: "DevOps", group: "tech" },
      { id: "security", label: "Security", group: "tech" },
    ],
  },
  {
    id: "creative",
    label: "Creative & Media",
    shortLabel: "Creative",
    categories: [
      { id: "design", label: "Design & Art", group: "creative" },
      { id: "writing", label: "Writing", group: "creative" },
      { id: "music", label: "Music & Audio", group: "creative" },
      { id: "film-media", label: "Film & Media", group: "creative" },
      { id: "gaming", label: "Gaming", group: "creative" },
    ],
  },
  {
    id: "academia",
    label: "Academia & Research",
    shortLabel: "Academia",
    categories: [
      { id: "study", label: "Study", group: "academia" },
      { id: "research", label: "Research", group: "academia" },
      { id: "science", label: "Science", group: "academia" },
      { id: "mathematics", label: "Mathematics", group: "academia" },
      { id: "humanities", label: "Humanities", group: "academia" },
    ],
  },
];

export const PLANET_CATEGORIES: readonly PlanetCategoryOption[] =
  PLANET_CATEGORY_GROUPS.flatMap((g) => g.categories);

const CATEGORY_BY_KEY = new Map<string, PlanetCategoryOption>();
for (const opt of PLANET_CATEGORIES) {
  CATEGORY_BY_KEY.set(opt.id.toLowerCase(), opt);
  CATEGORY_BY_KEY.set(opt.label.toLowerCase(), opt);
}

export function sanitizeCategory(raw: unknown): PlanetCategory {
  const clean = String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[^a-zA-Z0-9 &/_+-]/g, "")
    .trim()
    .slice(0, 32);
  if (!clean) return "engineering";
  const matched = CATEGORY_BY_KEY.get(clean.toLowerCase());
  return matched ? matched.id : clean;
}

export function formatCategoryLabel(cat: string): string {
  const clean = sanitizeCategory(cat);
  const matched = CATEGORY_BY_KEY.get(clean.toLowerCase());
  return matched ? matched.label : clean;
}

export function getCategoryGroup(cat: string): PlanetCategoryGroupId | "custom" {
  const matched = CATEGORY_BY_KEY.get(String(cat || "").trim().toLowerCase());
  return matched ? matched.group : "custom";
}

export function isPremadeCategory(cat: string): boolean {
  return CATEGORY_BY_KEY.has(String(cat || "").trim().toLowerCase());
}

export interface PlanetPublishInfo {
  mode: "snapshot" | "live";
  includeDoc: boolean;
  includeBoard: boolean;
  includeChat: boolean;
  publishedAt: number;
  summary: string;
  badges: string[];
}

export interface StarterBoardNode {
  id: string;
  type: "rectangle" | "ellipse" | "text" | "arrow";
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
}

export interface PlanetStarterData {
  docHeading: string;
  docParagraphs: string[];
  boardNodes: StarterBoardNode[];
}

export interface PlanetRecord {
  slug: string;
  title: string;
  description: string;
  category: PlanetCategory;
  visibility: PlanetVisibility;
  lifecycle: PlanetLifecycle;
  knockGate: boolean;
  passcode: string;
  inviteToken: string;
  ownerHandle: string | null;
  hostSecret: string;
  persistChat: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  activeCount: number;
  published?: PlanetPublishInfo;
  starter?: PlanetStarterData;
}

export interface LocalIdentity {
  sessionId: string;
  hostSecret: string;
  callsign: string;
}

export interface ReportRecord {
  id: string;
  slug: string;
  category: string;
  notes: string;
  createdAt: number;
}

const IDENTITY_KEY = "orbit_local_identity";
const REGISTRY_KEY = "orbit_planets_registry";
const REPORTS_KEY = "orbit_moderation_reports";
const SEED_VERSION_KEY = "orbit_seed_version";
const EXPIRED_SLUGS_KEY = "orbit_expired_ephemeral_slugs";
const CURRENT_SEED_VERSION = "3";
export const EPHEMERAL_TTL_MS = 15 * 60 * 1000;

const locallyExpiredSlugs = new Set<string>();

function loadExpiredSlugSet(): Set<string> {
  try {
    const raw = sessionStorage.getItem(EXPIRED_SLUGS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) {
        for (const s of arr) {
          if (typeof s === "string") locallyExpiredSlugs.add(s);
        }
      }
    }
  } catch {
    // ignore
  }
  return locallyExpiredSlugs;
}

function recordExpiredSlug(slug: string): void {
  locallyExpiredSlugs.add(slug);
  try {
    sessionStorage.setItem(EXPIRED_SLUGS_KEY, JSON.stringify(Array.from(locallyExpiredSlugs).slice(-60)));
  } catch {
    // ignore
  }
}

export function deletePlanetIndexedDb(slug: string): void {
  try {
    indexedDB.deleteDatabase(`orbit-planet-${slug}`);
  } catch {
    // ignore
  }
}

export function wasPlanetLocallyExpired(slug: string): boolean {
  return loadExpiredSlugSet().has(slug);
}

export function clearExpiredSlugFlag(slug: string): void {
  locallyExpiredSlugs.delete(slug);
  try {
    sessionStorage.setItem(EXPIRED_SLUGS_KEY, JSON.stringify(Array.from(locallyExpiredSlugs).slice(-60)));
  } catch {
    // ignore
  }
}

const LEGACY_EXAMPLE_SLUGS = new Set([
  "distributed-systems",
  "monochrome-ui-kit",
  "rust-wasm-notes",
  "ambient-sketch",
  "ambient-shader-lab",
  "product-strategy",
]);

const CALLSIGNS = [
  "Vega-42",
  "Lyra-09",
  "Altair-08",
  "Ceres-91",
  "Rigel-17",
  "Nova-64",
] as const;

export const CURATED_SEED_SLUGS = new Set<string>();

function randomToken(len = 16): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < len; i++) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  }
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${randomToken(8)}`;
}

export function randomPlanetSlug(): string {
  return randomToken(6);
}

export function getLocalIdentity(): LocalIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalIdentity>;
      if (parsed.sessionId && parsed.hostSecret && parsed.callsign) {
        return parsed as LocalIdentity;
      }
    }
  } catch {
    // ignore storage errors
  }

  const created: LocalIdentity = {
    sessionId: makeUuid(),
    hostSecret: randomToken(32),
    callsign: CALLSIGNS[Math.floor(Math.random() * CALLSIGNS.length)],
  };
  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(created));
  } catch {
    // ignore storage errors
  }
  return created;
}

export function updateLocalCallsign(callsign: string): LocalIdentity {
  const clean = callsign.trim().slice(0, 24) || "Vega-42";
  const next: LocalIdentity = { ...getLocalIdentity(), callsign: clean };
  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

function loadRegistryMap(): Record<string, PlanetRecord> {
  let map: Record<string, PlanetRecord> = {};
  try {
    const raw = localStorage.getItem(REGISTRY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object") {
        map = parsed as Record<string, PlanetRecord>;
      }
    }
  } catch {
    map = {};
  }

  let seededVersion = "";
  try {
    seededVersion = localStorage.getItem(SEED_VERSION_KEY) || "";
  } catch {
    // ignore
  }

  if (seededVersion !== CURRENT_SEED_VERSION) {
    // Remove legacy example seed planets from returning users' local storage
    for (const [slug, rec] of Object.entries(map)) {
      if (rec?.hostSecret === "seed-host" || LEGACY_EXAMPLE_SLUGS.has(slug)) {
        delete map[slug];
      }
    }
    try {
      localStorage.setItem(SEED_VERSION_KEY, CURRENT_SEED_VERSION);
      localStorage.setItem(REGISTRY_KEY, JSON.stringify(map));
    } catch {
      // ignore
    }
  }

  // Auto-purge ephemeral planets idle longer than EPHEMERAL_TTL_MS (15 minutes)
  const now = Date.now();
  let purgedAny = false;
  for (const [slug, rec] of Object.entries(map)) {
    if (!rec || rec.lifecycle === "persistent") continue;
    const lastSeen = rec.updatedAt || rec.createdAt || 0;
    if (lastSeen > 0 && now - lastSeen > EPHEMERAL_TTL_MS) {
      delete map[slug];
      recordExpiredSlug(slug);
      deletePlanetIndexedDb(slug);
      purgedAny = true;
    }
  }
  if (purgedAny) {
    try {
      localStorage.setItem(REGISTRY_KEY, JSON.stringify(map));
    } catch {
      // ignore
    }
  }

  return map;
}

export function purgeExpiredEphemeralPlanets(): string[] {
  const before = new Set(loadExpiredSlugSet());
  loadRegistryMap();
  return Array.from(locallyExpiredSlugs).filter((s) => !before.has(s));
}

export function touchPlanetActivity(slug: string): void {
  const map = loadRegistryMap();
  const existing = map[slug];
  if (!existing) return;
  map[slug] = { ...existing, updatedAt: Date.now() };
  saveRegistryMap(map);
}

function saveRegistryMap(map: Record<string, PlanetRecord>): void {
  try {
    localStorage.setItem(REGISTRY_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getPlanet(slug: string): PlanetRecord | null {
  const map = loadRegistryMap();
  return map[slug] || null;
}

export function ensurePlanetForSlug(slug: string, ownerHandle: string | null = null): PlanetRecord {
  const existing = getPlanet(slug);
  if (existing) return existing;
  return createPlanet({ slug, ownerHandle, hostSecret: "remote-host" });
}

export function createPlanet(opts?: {
  slug?: string;
  title?: string;
  description?: string;
  visibility?: PlanetVisibility;
  category?: PlanetCategory;
  ownerHandle?: string | null;
  hostSecret?: string;
  starter?: PlanetStarterData;
}): PlanetRecord {
  const map = loadRegistryMap();
  const ident = getLocalIdentity();
  const now = Date.now();

  let slug = (opts?.slug || randomPlanetSlug()).trim().toLowerCase().replace(/[^a-z0-9-_]/g, "");
  if (!slug) slug = randomPlanetSlug();
  clearExpiredSlugFlag(slug);

  const visibility = opts?.visibility || "private";
  const description =
    (opts?.description || "").trim().slice(0, 320) ||
    "Collaborative Orbit Planet with shared docs, whiteboard, chat, voice, and music.";
  const record: PlanetRecord = {
    slug,
    title: (opts?.title || "").trim() || `Planet ${slug.toUpperCase()}`,
    description,
    category: sanitizeCategory(opts?.category || "engineering"),
    visibility,
    lifecycle: opts?.ownerHandle ? "persistent" : "ephemeral",
    knockGate: false,
    passcode: "",
    inviteToken: randomToken(16),
    ownerHandle: opts?.ownerHandle || null,
    hostSecret: opts?.hostSecret ?? ident.hostSecret,
    persistChat: false,
    archived: false,
    createdAt: now,
    updatedAt: now,
    activeCount: 1,
    published:
      visibility === "public"
        ? {
            mode: "live",
            includeDoc: true,
            includeBoard: true,
            includeChat: false,
            publishedAt: now,
            summary: description,
            badges: ["DOC", "BOARD"],
          }
        : undefined,
    starter: opts?.starter,
  };

  map[slug] = record;
  saveRegistryMap(map);
  void syncPlanetToBackend(record);
  return record;
}

export function upsertPlanet(record: PlanetRecord): PlanetRecord {
  const map = loadRegistryMap();
  const updated: PlanetRecord = {
    ...record,
    category: sanitizeCategory(record.category),
    updatedAt: Date.now(),
  };
  map[updated.slug] = updated;
  saveRegistryMap(map);
  void syncPlanetToBackend(updated);
  return updated;
}

export function isPlanetHost(planet: PlanetRecord): boolean {
  const ident = getLocalIdentity();
  return planet.hostSecret === ident.hostSecret || planet.hostSecret === "seed-host";
}

export function claimPlanetOwnership(
  slug: string,
  ownerHandle: string,
  persistChat = false
): PlanetRecord | null {
  const existing = getPlanet(slug);
  if (!existing) return null;
  return upsertPlanet({
    ...existing,
    ownerHandle,
    lifecycle: "persistent",
    persistChat,
  });
}

export function listUserPlanets(ownerHandle: string | null): PlanetRecord[] {
  const map = loadRegistryMap();
  const ident = getLocalIdentity();
  return Object.values(map)
    .filter((p) => {
      if (CURATED_SEED_SLUGS.has(p.slug) && p.hostSecret === "seed-host") return false;
      if (ownerHandle && p.ownerHandle === ownerHandle) return true;
      return p.hostSecret === ident.hostSecret;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function listPublicPlanets(): PlanetRecord[] {
  const map = loadRegistryMap();
  return Object.values(map)
    .filter((p) => p.visibility === "public" && Boolean(p.published) && !p.archived)
    .sort((a, b) => (b.published?.publishedAt || b.updatedAt) - (a.published?.publishedAt || a.updatedAt));
}

export function deletePlanet(slug: string): void {
  const map = loadRegistryMap();
  delete map[slug];
  saveRegistryMap(map);
  try {
    indexedDB.deleteDatabase(`orbit-planet-${slug}`);
  } catch {
    // ignore indexeddb deletion errors
  }
}

export function reportPlanet(slug: string, category: string, notes = ""): ReportRecord {
  const report: ReportRecord = {
    id: makeUuid(),
    slug,
    category,
    notes: notes.trim(),
    createdAt: Date.now(),
  };
  try {
    const raw = localStorage.getItem(REPORTS_KEY);
    const list: ReportRecord[] = raw ? (JSON.parse(raw) as ReportRecord[]) : [];
    list.push(report);
    localStorage.setItem(REPORTS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
  if (typeof fetch === "function") {
    void fetch(`/api/planets/${encodeURIComponent(slug)}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category, notes: report.notes }),
    }).catch(() => {});
  }
  return report;
}

async function syncPlanetToBackend(record: PlanetRecord): Promise<void> {
  if (typeof fetch !== "function") return;
  if (record.visibility !== "public" && record.lifecycle !== "persistent") return;
  try {
    await fetch("/api/planets", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Orbit-Host-Secret": record.hostSecret,
      },
      body: JSON.stringify({
        slug: record.slug,
        title: record.title,
        description: record.description,
        category: record.category,
        visibility: record.visibility,
        lifecycle: record.lifecycle,
        knockGate: record.knockGate,
        ownerHandle: record.ownerHandle,
        published: record.published,
        archived: record.archived,
      }),
    });
  } catch {
    // local-first: ignore offline backend sync errors
  }
}

export async function refreshPublicPlanetsFromServer(): Promise<PlanetRecord[]> {
  if (typeof fetch !== "function") return listPublicPlanets();
  try {
    const res = await fetch("/api/explore");
    if (!res.ok) return listPublicPlanets();
    const data = (await res.json()) as { ok?: boolean; planets?: Partial<PlanetRecord>[] };
    if (!data.ok || !Array.isArray(data.planets)) return listPublicPlanets();
    const map = loadRegistryMap();
    const serverSlugs = new Set<string>();
    for (const remote of data.planets) {
      if (!remote.slug) continue;
      serverSlugs.add(remote.slug);
      const existing = map[remote.slug];
      const base = existing || createPlanet({ slug: remote.slug, visibility: "public" });
      map[remote.slug] = {
        ...base,
        ...remote,
        slug: remote.slug,
        hostSecret: existing?.hostSecret || "remote-host",
        published: remote.published || base.published || {
          mode: "live",
          includeDoc: true,
          includeBoard: true,
          includeChat: false,
          publishedAt: remote.updatedAt || Date.now(),
          summary: remote.description || base.description,
          badges: ["DOC", "BOARD"],
        },
      } as PlanetRecord;
    }
    // Prune stale remote public planets that were auto-purged on the server
    for (const [slug, rec] of Object.entries(map)) {
      if (rec.hostSecret === "remote-host" && rec.visibility === "public" && !serverSlugs.has(slug)) {
        delete map[slug];
      }
    }
    saveRegistryMap(map);
  } catch {
    // local-first fallback
  }
  return listPublicPlanets();
}

export function clearAllLocalOrbitData(): void {
  const map = loadRegistryMap();
  for (const slug of Object.keys(map)) {
    try {
      indexedDB.deleteDatabase(`orbit-planet-${slug}`);
    } catch {
      // ignore
    }
  }
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("orbit_")) keysToRemove.push(k);
    }
    for (const k of keysToRemove) localStorage.removeItem(k);
  } catch {
    // ignore
  }
}
