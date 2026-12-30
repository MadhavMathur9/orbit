// Numeric fontFamily IDs matching Excalidraw's built-in FONT_FAMILY map
// (kept decoupled from @excalidraw/excalidraw so the 4.8 MB board bundle stays 100% lazy)
const FONT_FAMILY = {
  Virgil: 1,
  Helvetica: 2,
  Cascadia: 3,
  Excalifont: 5,
  Nunito: 6,
  "Lilita One": 7,
  "Comic Shanns": 8,
  "Liberation Sans": 9,
} as const;

let liveExcalidrawFonts: Record<string, number> | null = null;

export type GoogleFontCategory = "sans" | "serif" | "display" | "handwriting" | "mono";

export interface PublicFontSpec {
  name: string;
  category: GoogleFontCategory;
  cssFallback: string;
  cssValue: string;
  isGoogle: boolean;
  /** Optional native Excalidraw numeric fontFamily id */
  nativeBoardId?: number;
}

const RAW_GOOGLE_FONTS: ReadonlyArray<readonly [string, GoogleFontCategory]> = [
  // Sans-Serif (50)
  ["Geist", "sans"],
  ["Inter", "sans"],
  ["Roboto", "sans"],
  ["Open Sans", "sans"],
  ["Lato", "sans"],
  ["Montserrat", "sans"],
  ["Poppins", "sans"],
  ["Nunito", "sans"],
  ["Nunito Sans", "sans"],
  ["Plus Jakarta Sans", "sans"],
  ["DM Sans", "sans"],
  ["Work Sans", "sans"],
  ["Manrope", "sans"],
  ["Outfit", "sans"],
  ["Figtree", "sans"],
  ["Sora", "sans"],
  ["Space Grotesk", "sans"],
  ["Raleway", "sans"],
  ["Ubuntu", "sans"],
  ["Rubik", "sans"],
  ["Mulish", "sans"],
  ["Barlow", "sans"],
  ["Oswald", "sans"],
  ["Quicksand", "sans"],
  ["Karla", "sans"],
  ["Cabin", "sans"],
  ["Hind", "sans"],
  ["Titillium Web", "sans"],
  ["Source Sans 3", "sans"],
  ["IBM Plex Sans", "sans"],
  ["Noto Sans", "sans"],
  ["PT Sans", "sans"],
  ["Fira Sans", "sans"],
  ["Exo 2", "sans"],
  ["Lexend", "sans"],
  ["Urbanist", "sans"],
  ["Syne", "sans"],
  ["Albert Sans", "sans"],
  ["Red Hat Display", "sans"],
  ["Instrument Sans", "sans"],
  ["Bricolage Grotesque", "sans"],
  ["Onest", "sans"],
  ["Archivo", "sans"],
  ["Jost", "sans"],
  ["Chivo", "sans"],
  ["Questrial", "sans"],
  ["Maven Pro", "sans"],
  ["Signika", "sans"],
  ["Heebo", "sans"],
  ["Public Sans", "sans"],

  // Serif (28)
  ["Newsreader", "serif"],
  ["Playfair Display", "serif"],
  ["Merriweather", "serif"],
  ["Lora", "serif"],
  ["PT Serif", "serif"],
  ["Libre Baskerville", "serif"],
  ["EB Garamond", "serif"],
  ["Crimson Pro", "serif"],
  ["Cormorant Garamond", "serif"],
  ["Source Serif 4", "serif"],
  ["Bitter", "serif"],
  ["Spectral", "serif"],
  ["DM Serif Display", "serif"],
  ["Fraunces", "serif"],
  ["Instrument Serif", "serif"],
  ["Cardo", "serif"],
  ["Domine", "serif"],
  ["Vollkorn", "serif"],
  ["Arvo", "serif"],
  ["Zilla Slab", "serif"],
  ["Roboto Slab", "serif"],
  ["Bree Serif", "serif"],
  ["Bodoni Moda", "serif"],
  ["Cinzel", "serif"],
  ["Alegreya", "serif"],
  ["Noto Serif", "serif"],
  ["Gelacio", "serif"],
  ["Old Standard TT", "serif"],

  // Display & Editorial (24)
  ["Michroma", "display"],
  ["Bebas Neue", "display"],
  ["Anton", "display"],
  ["Abril Fatface", "display"],
  ["Righteous", "display"],
  ["Fredoka", "display"],
  ["Comfortaa", "display"],
  ["Lobster", "display"],
  ["Pacifico", "display"],
  ["Alfa Slab One", "display"],
  ["Teko", "display"],
  ["Staatliches", "display"],
  ["Bungee", "display"],
  ["Press Start 2P", "display"],
  ["Orbitron", "display"],
  ["Audiowide", "display"],
  ["Chakra Petch", "display"],
  ["Cinzel Decorative", "display"],
  ["Lilita One", "display"],
  ["Unbounded", "display"],
  ["Silkscreen", "display"],
  ["Bangers", "display"],
  ["Special Elite", "display"],
  ["Syncopate", "display"],

  // Handwriting & Script (16)
  ["Caveat", "handwriting"],
  ["Dancing Script", "handwriting"],
  ["Satisfy", "handwriting"],
  ["Indie Flower", "handwriting"],
  ["Shadows Into Light", "handwriting"],
  ["Amatic SC", "handwriting"],
  ["Permanent Marker", "handwriting"],
  ["Kalam", "handwriting"],
  ["Patrick Hand", "handwriting"],
  ["Architects Daughter", "handwriting"],
  ["Courgette", "handwriting"],
  ["Great Vibes", "handwriting"],
  ["Sacramento", "handwriting"],
  ["Kaushan Script", "handwriting"],
  ["Gloria Hallelujah", "handwriting"],
  ["Handlee", "handwriting"],

  // Monospace (16)
  ["JetBrains Mono", "mono"],
  ["Fira Code", "mono"],
  ["IBM Plex Mono", "mono"],
  ["Source Code Pro", "mono"],
  ["Roboto Mono", "mono"],
  ["Space Mono", "mono"],
  ["Inconsolata", "mono"],
  ["Ubuntu Mono", "mono"],
  ["DM Mono", "mono"],
  ["Geist Mono", "mono"],
  ["Courier Prime", "mono"],
  ["Share Tech Mono", "mono"],
  ["Victor Mono", "mono"],
  ["Red Hat Mono", "mono"],
  ["Azeret Mono", "mono"],
  ["Anonymous Pro", "mono"],
];

function fallbackFor(cat: GoogleFontCategory): string {
  if (cat === "serif") return "Georgia, serif";
  if (cat === "mono") return "ui-monospace, monospace";
  if (cat === "handwriting") return "cursive";
  return "system-ui, -apple-system, sans-serif";
}

export function buildFontCssValue(name: string, category: GoogleFontCategory = "sans"): string {
  return `"${name}", ${fallbackFor(category)}`;
}

export const GOOGLE_PUBLIC_FONTS: readonly PublicFontSpec[] = RAW_GOOGLE_FONTS.map(
  ([name, category]) => ({
    name,
    category,
    cssFallback: fallbackFor(category),
    cssValue: buildFontCssValue(name, category),
    isGoogle: true,
  })
);

export const SYSTEM_FALLBACK_FONTS: readonly PublicFontSpec[] = [
  {
    name: "System UI",
    category: "sans",
    cssFallback: "sans-serif",
    cssValue: "system-ui, -apple-system, sans-serif",
    isGoogle: false,
  },
  {
    name: "Georgia",
    category: "serif",
    cssFallback: "serif",
    cssValue: "Georgia, serif",
    isGoogle: false,
  },
];

export const NATIVE_BOARD_FONTS: readonly PublicFontSpec[] = [
  {
    name: "Excalifont",
    category: "handwriting",
    cssFallback: "cursive",
    cssValue: '"Excalifont", cursive',
    isGoogle: false,
    nativeBoardId: FONT_FAMILY.Excalifont,
  },
  {
    name: "Helvetica",
    category: "sans",
    cssFallback: "sans-serif",
    cssValue: "Helvetica, Arial, sans-serif",
    isGoogle: false,
    nativeBoardId: FONT_FAMILY.Helvetica,
  },
  {
    name: "Cascadia",
    category: "mono",
    cssFallback: "monospace",
    cssValue: '"Cascadia", monospace',
    isGoogle: false,
    nativeBoardId: FONT_FAMILY.Cascadia,
  },
];

const PRELOADED_FONTS = new Set<string>(["Geist", "JetBrains Mono", "Michroma", "Newsreader"]);
const requestedFonts = new Set<string>(PRELOADED_FONTS);
const customLoadedFonts = new Map<string, PublicFontSpec>();

const boardNameToId = new Map<string, number>();
const boardIdToName = new Map<number, string>();
let nextBoardFontId = 20;

// Seed Excalidraw built-in IDs
boardNameToId.set("Virgil", FONT_FAMILY.Virgil);
boardIdToName.set(FONT_FAMILY.Virgil, "Virgil");
boardNameToId.set("Helvetica", FONT_FAMILY.Helvetica);
boardIdToName.set(FONT_FAMILY.Helvetica, "Helvetica");
boardNameToId.set("Cascadia", FONT_FAMILY.Cascadia);
boardIdToName.set(FONT_FAMILY.Cascadia, "Cascadia");
boardNameToId.set("Excalifont", FONT_FAMILY.Excalifont);
boardIdToName.set(FONT_FAMILY.Excalifont, "Excalifont");
boardNameToId.set("Nunito", FONT_FAMILY.Nunito);
boardIdToName.set(FONT_FAMILY.Nunito, "Nunito");
boardNameToId.set("Lilita One", FONT_FAMILY["Lilita One"]);
boardIdToName.set(FONT_FAMILY["Lilita One"], "Lilita One");
boardNameToId.set("Comic Shanns", FONT_FAMILY["Comic Shanns"]);
boardIdToName.set(FONT_FAMILY["Comic Shanns"], "Comic Shanns");
boardNameToId.set("Liberation Sans", FONT_FAMILY["Liberation Sans"]);
boardIdToName.set(FONT_FAMILY["Liberation Sans"], "Liberation Sans");

// Pre-register deterministic IDs for all curated Google Fonts
for (const spec of GOOGLE_PUBLIC_FONTS) {
  if (boardNameToId.has(spec.name)) continue;
  const id = nextBoardFontId++;
  boardNameToId.set(spec.name, id);
  boardIdToName.set(id, spec.name);
}

/** Called lazily by BoardPanel when @excalidraw/excalidraw mounts. */
export function attachExcalidrawFontMap(target: Record<string, number>): void {
  liveExcalidrawFonts = target;
  for (const [name, id] of boardNameToId.entries()) {
    if (id >= 100) {
      target[`"${name}"`] = id;
    }
  }
}

export function registerBoardGoogleFont(name: string): number {
  const clean = name.trim();
  const existing = boardNameToId.get(clean);
  if (existing !== undefined) return existing;
  const id = nextBoardFontId++;
  boardNameToId.set(clean, id);
  boardIdToName.set(id, clean);
  if (liveExcalidrawFonts) {
    liveExcalidrawFonts[`"${clean}"`] = id;
  }
  return id;
}

export function getBoardFontNameById(id: number): string {
  return boardIdToName.get(id) || "Helvetica";
}

function encodeGoogleFontFamily(name: string): string {
  return encodeURIComponent(name.trim()).replace(/%20/g, "+");
}

function injectGoogleFontLink(names: string[]): void {
  if (typeof document === "undefined" || names.length === 0) return;
  const params = names.map((n) => `family=${encodeGoogleFontFamily(n)}`).join("&");
  const href = `https://fonts.googleapis.com/css2?${params}&display=swap`;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.dataset.orbitGfont = names.join(",");
  document.head.appendChild(link);
}

/** Batch-load Google Fonts lazily (skips already-requested fonts, chunks URLs safely) */
export function loadGoogleFontsBatch(names: string[]): void {
  const pending: string[] = [];
  for (const raw of names) {
    const clean = raw.trim();
    if (!clean || requestedFonts.has(clean)) continue;
    if (clean === "System UI" || clean === "Georgia" || clean === "Helvetica" || clean === "Excalifont" || clean === "Cascadia") {
      continue;
    }
    requestedFonts.add(clean);
    pending.push(clean);
  }
  if (pending.length === 0) return;

  const CHUNK_SIZE = 14;
  for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
    injectGoogleFontLink(pending.slice(i, i + CHUNK_SIZE));
  }
}

/** Load a specific Google Font and resolve once the browser has fetched its glyphs */
export async function loadGoogleFont(name: string): Promise<void> {
  const clean = name.trim();
  if (!clean) return;
  loadGoogleFontsBatch([clean]);
  if (typeof document !== "undefined" && document.fonts) {
    try {
      await Promise.race([
        document.fonts.load(`400 18px "${clean}"`),
        new Promise((resolve) => window.setTimeout(resolve, 1400)),
      ]);
    } catch {
      // ignore offline / unavailable font errors
    }
  }
}

export function rememberCustomGoogleFont(name: string): PublicFontSpec {
  const clean = name.trim();
  const existing =
    GOOGLE_PUBLIC_FONTS.find((f) => f.name.toLowerCase() === clean.toLowerCase()) ||
    customLoadedFonts.get(clean.toLowerCase());
  if (existing) return existing;
  const spec: PublicFontSpec = {
    name: clean,
    category: "sans",
    cssFallback: "system-ui, sans-serif",
    cssValue: buildFontCssValue(clean, "sans"),
    isGoogle: true,
  };
  customLoadedFonts.set(clean.toLowerCase(), spec);
  registerBoardGoogleFont(clean);
  return spec;
}

export function getAllAvailableFonts(includeBoardNatives = false): PublicFontSpec[] {
  const custom = Array.from(customLoadedFonts.values());
  return includeBoardNatives
    ? [...NATIVE_BOARD_FONTS, ...custom, ...GOOGLE_PUBLIC_FONTS]
    : [...custom, ...GOOGLE_PUBLIC_FONTS, ...SYSTEM_FALLBACK_FONTS];
}

export function extractFontDisplayName(rawCssFamily: string, fallbackLabel = "Geist"): string {
  const cleaned = rawCssFamily.split(",")[0]?.replace(/["']/g, "").trim();
  if (!cleaned) return fallbackLabel;
  if (cleaned === "system-ui" || cleaned === "-apple-system") return "System UI";
  return cleaned;
}
