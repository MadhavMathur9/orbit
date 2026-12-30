export type PlanetVisibility = "private" | "unlisted" | "public";
export type PlanetLifecycle = "ephemeral" | "persistent";
export type PlanetCategory = "engineering" | "design" | "study" | "music";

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
const CURRENT_SEED_VERSION = "2";

const CALLSIGNS = [
  "Vega-42",
  "Lyra-09",
  "Altair-08",
  "Ceres-91",
  "Rigel-17",
  "Nova-64",
] as const;

export const CURATED_SEED_SLUGS = new Set([
  "distributed-systems",
  "monochrome-ui-kit",
  "rust-wasm-notes",
  "ambient-sketch",
  "ambient-shader-lab",
  "product-strategy",
]);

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

function createCuratedSeeds(now: number): PlanetRecord[] {
  return [
    {
      slug: "distributed-systems",
      title: "Distributed Systems Study Map",
      description: "Consensus notes, Raft state transitions, and annotated failure diagrams.",
      category: "study",
      visibility: "public",
      lifecycle: "persistent",
      knockGate: false,
      passcode: "",
      inviteToken: "raft01",
      ownerHandle: "Orbit Community",
      hostSecret: "seed-host",
      persistChat: false,
      archived: false,
      createdAt: now - 86400_000 * 3,
      updatedAt: now - 120_000,
      activeCount: 6,
      published: {
        mode: "live",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: now - 86400_000,
        summary: "Consensus notes, Raft state transitions, and annotated failure diagrams.",
        badges: ["DOC", "BOARD"],
      },
      starter: {
        docHeading: "Raft Consensus & Term Elections",
        docParagraphs: [
          "Each node runs in one of three states: Follower, Candidate, or Leader. Elections trigger when a randomized election timeout elapses without an AppendEntries heartbeat.",
          "Split-vote recovery relies on asymmetric backoff timers (150ms–300ms) and monotonic term numbers so stale leaders step down immediately.",
        ],
        boardNodes: [
          { id: "ds-1", type: "rectangle", x: 80, y: 120, width: 160, height: 68, text: "FOLLOWER" },
          { id: "ds-2", type: "arrow", x: 250, y: 154, width: 70, height: 0 },
          { id: "ds-3", type: "rectangle", x: 330, y: 120, width: 160, height: 68, text: "CANDIDATE" },
          { id: "ds-4", type: "arrow", x: 500, y: 154, width: 70, height: 0 },
          { id: "ds-5", type: "rectangle", x: 580, y: 120, width: 160, height: 68, text: "LEADER" },
        ],
      },
    },
    {
      slug: "monochrome-ui-kit",
      title: "Monochrome UI Grid Kit",
      description: "Spatial typography rules, wireframe primitives, and dark-surface contrast tokens.",
      category: "design",
      visibility: "public",
      lifecycle: "persistent",
      knockGate: false,
      passcode: "",
      inviteToken: "grid02",
      ownerHandle: "Orbit Design",
      hostSecret: "seed-host",
      persistChat: false,
      archived: false,
      createdAt: now - 86400_000 * 5,
      updatedAt: now - 3600_000 * 4,
      activeCount: 0,
      published: {
        mode: "snapshot",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: now - 86400_000 * 2,
        summary: "Spatial typography rules, wireframe primitives, and dark-surface contrast tokens.",
        badges: ["BOARD", "DOC"],
      },
      starter: {
        docHeading: "Monochromatic Contrast Scale",
        docParagraphs: [
          "Void ground sits at #040406 while primary workspaces elevate cleanly to #0A0A0C and floating toolbars rest at #141417 with 1px #242429 borders.",
          "Secondary text uses #A1A1AA for high WCAG AA contrast without visual glare during multi-hour sessions.",
        ],
        boardNodes: [
          { id: "ui-1", type: "rectangle", x: 90, y: 90, width: 220, height: 140, text: "#040406 VOID" },
          { id: "ui-2", type: "rectangle", x: 350, y: 90, width: 220, height: 140, text: "#141417 SURFACE" },
        ],
      },
    },
    {
      slug: "rust-wasm-notes",
      title: "Rust/WASM Particle Notes",
      description: "Zero-copy linear memory buffers, radix depth sorting, and WebGL 2.0 shaders.",
      category: "engineering",
      visibility: "public",
      lifecycle: "persistent",
      knockGate: false,
      passcode: "",
      inviteToken: "wasm03",
      ownerHandle: "Orbit Core",
      hostSecret: "seed-host",
      persistChat: false,
      archived: false,
      createdAt: now - 86400_000 * 2,
      updatedAt: now - 90_000,
      activeCount: 4,
      published: {
        mode: "live",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: now - 86400_000,
        summary: "Zero-copy linear memory buffers, radix depth sorting, and WebGL 2.0 shaders.",
        badges: ["DOC", "BOARD"],
      },
      starter: {
        docHeading: "Linear Memory Instanced Pipeline",
        docParagraphs: [
          "Rust updates 21,000 particle transforms in-place and runs a two-pass 8-bit radix sort on viewZ depth keys so WebGL 2.0 renders soft alpha impostors without depth writes.",
          "TypeScript reads Float32Array slices straight from WebAssembly.Memory without serialization or garbage collection overhead.",
        ],
        boardNodes: [
          { id: "rw-1", type: "rectangle", x: 70, y: 120, width: 175, height: 70, text: "RUST WASM SIM" },
          { id: "rw-2", type: "arrow", x: 255, y: 155, width: 70, height: 0 },
          { id: "rw-3", type: "rectangle", x: 335, y: 120, width: 190, height: 70, text: "RADIX DEPTH SORT" },
          { id: "rw-4", type: "arrow", x: 535, y: 155, width: 70, height: 0 },
          { id: "rw-5", type: "rectangle", x: 615, y: 120, width: 175, height: 70, text: "WEBGL2 INSTANCED" },
        ],
      },
    },
    {
      slug: "ambient-sketch",
      title: "Late-Night Ambient Sketch Session",
      description: "Open generative sketchboard paired with a synced Audius ambient queue.",
      category: "music",
      visibility: "public",
      lifecycle: "persistent",
      knockGate: false,
      passcode: "",
      inviteToken: "ambi04",
      ownerHandle: "Solis",
      hostSecret: "seed-host",
      persistChat: false,
      archived: false,
      createdAt: now - 86400_000,
      updatedAt: now - 45_000,
      activeCount: 9,
      published: {
        mode: "live",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: now - 43200_000,
        summary: "Open generative sketchboard paired with a synced Audius ambient queue.",
        badges: ["BOARD", "AUDIUS"],
      },
      starter: {
        docHeading: "Track Queue & Listening Notes",
        docParagraphs: [
          "Open the Music panel and hit Play so everyone in this Planet listens in sync.",
          "Feel free to sketch visual motifs on the whiteboard while ambient tracks cycle.",
        ],
        boardNodes: [
          { id: "as-1", type: "ellipse", x: 240, y: 95, width: 220, height: 150, text: "SYNCED AUDIO ROOM" },
        ],
      },
    },
    {
      slug: "ambient-shader-lab",
      title: "Ambient Shader Lab",
      description: "GLSL fragment ray-marching notes, sphere lighting math, and live test patches.",
      category: "engineering",
      visibility: "public",
      lifecycle: "persistent",
      knockGate: false,
      passcode: "",
      inviteToken: "glsl05",
      ownerHandle: "Orbit Labs",
      hostSecret: "seed-host",
      persistChat: false,
      archived: false,
      createdAt: now - 86400_000 * 4,
      updatedAt: now - 300_000,
      activeCount: 5,
      published: {
        mode: "live",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: now - 86400_000,
        summary: "GLSL fragment ray-marching notes, sphere lighting math, and live test patches.",
        badges: ["BOARD", "DOC"],
      },
      starter: {
        docHeading: "Ray-Shaded Billboard Sphere Normals",
        docParagraphs: [
          "Recover sphere surface normal analytically per quad fragment: nz = sqrt(1.0 - dot(uv, uv)). Combine upper-left directional Lambertian diffuse with Fresnel rim falloff.",
        ],
        boardNodes: [
          { id: "sh-1", type: "ellipse", x: 180, y: 100, width: 160, height: 160, text: "N = normalize(uv, nz)" },
          { id: "sh-2", type: "rectangle", x: 410, y: 145, width: 210, height: 70, text: "SPECULAR + RIM" },
        ],
      },
    },
    {
      slug: "product-strategy",
      title: "Product Strategy Canvas",
      description: "Collaborative flow diagrams, interface critiques, and feature roadmap snapshots.",
      category: "design",
      visibility: "public",
      lifecycle: "persistent",
      knockGate: false,
      passcode: "",
      inviteToken: "plan06",
      ownerHandle: "Orbit Studio",
      hostSecret: "seed-host",
      persistChat: false,
      archived: false,
      createdAt: now - 86400_000 * 6,
      updatedAt: now - 180_000,
      activeCount: 2,
      published: {
        mode: "live",
        includeDoc: true,
        includeBoard: true,
        includeChat: false,
        publishedAt: now - 86400_000 * 2,
        summary: "Collaborative flow diagrams, interface critiques, and feature roadmap snapshots.",
        badges: ["DOC", "BOARD"],
      },
      starter: {
        docHeading: "Core Loop Milestones",
        docParagraphs: [
          "1. Zero-login 1-click Planet spawn from landing hero.",
          "2. Real-time CRDT Doc + Whiteboard + Chat + Voice + Music in one dark monochrome workspace.",
          "3. Opt-in save and selective Explore publishing (excluding private chat by default).",
        ],
        boardNodes: [
          { id: "ps-1", type: "rectangle", x: 80, y: 120, width: 170, height: 68, text: "01 SPAWN" },
          { id: "ps-2", type: "rectangle", x: 290, y: 120, width: 170, height: 68, text: "02 COLLABORATE" },
          { id: "ps-3", type: "rectangle", x: 500, y: 120, width: 170, height: 68, text: "03 KEEP OR SHARE" },
        ],
      },
    },
  ];
}

function loadRegistryMap(): Record<string, PlanetRecord> {
  const now = Date.now();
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
    for (const seed of createCuratedSeeds(now)) {
      if (!map[seed.slug]) {
        map[seed.slug] = seed;
      }
    }
    try {
      localStorage.setItem(SEED_VERSION_KEY, CURRENT_SEED_VERSION);
      localStorage.setItem(REGISTRY_KEY, JSON.stringify(map));
    } catch {
      // ignore
    }
  }

  return map;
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

  const visibility = opts?.visibility || "private";
  const description = "Collaborative Orbit Planet with shared docs, whiteboard, chat, voice, and music.";
  const record: PlanetRecord = {
    slug,
    title: (opts?.title || "").trim() || `Planet ${slug.toUpperCase()}`,
    description,
    category: opts?.category || "engineering",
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
  const updated: PlanetRecord = { ...record, updatedAt: Date.now() };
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
    for (const remote of data.planets) {
      if (!remote.slug) continue;
      const existing = map[remote.slug];
      map[remote.slug] = {
        ...(existing || createPlanet({ slug: remote.slug, visibility: "public" })),
        ...remote,
        slug: remote.slug,
        hostSecret: existing?.hostSecret || "remote-host",
      } as PlanetRecord;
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
