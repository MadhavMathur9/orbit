export type OrbitTheme = "dark" | "light";

const STORAGE_KEY = "orbit_theme";
const listeners = new Set<(theme: OrbitTheme) => void>();

export function getTheme(): OrbitTheme {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "light" || attr === "dark") return attr;
  }
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage errors
  }
  return "dark";
}

export function setTheme(next: OrbitTheme): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  for (const cb of listeners) {
    try {
      cb(next);
    } catch {
      // ignore subscriber errors
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("orbit:theme-change", { detail: { theme: next } }));
  }
}

export function toggleTheme(): OrbitTheme {
  const next: OrbitTheme = getTheme() === "dark" ? "light" : "dark";
  setTheme(next);
  return next;
}

export function subscribeTheme(cb: (theme: OrbitTheme) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
