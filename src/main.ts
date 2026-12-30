import { initLandingUi, isUserSignedIn } from "./landing-ui.ts";
import { initClientObservability } from "./observability.ts";
import { OrbitEngine } from "./orbit-engine.ts";
import type { OrbitFormation } from "./types.ts";
import { WasmSimulation } from "./wasm-sim.ts";

initClientObservability();

const canvas = document.getElementById("orbit-canvas") as HTMLCanvasElement;
const brandLink = document.getElementById("brand-link");
const hintToast = document.getElementById("hint-toast");
const hintClose = document.getElementById("hint-close");

// Cycles automatically through 4 bottom-right formations:
// 0: Sculpted Orb -> 1: Constellation -> 2: Keplerian Corona -> 3: Harmonic Gyro
const CYCLE_SEQUENCE: ReadonlyArray<{ formation: OrbitFormation; holdMs: number }> = [
  { formation: 0, holdMs: 9000 },
  { formation: 1, holdMs: 8000 },
  { formation: 2, holdMs: 8000 },
  { formation: 3, holdMs: 8000 },
];

function createInteractionHintController(): { syncWithAuth: (signedIn: boolean) => void } {
  let dismissedForSession = false;
  let hideTimer = 0;

  const hideNow = (immediate = false): void => {
    if (!hintToast) return;
    window.clearTimeout(hideTimer);
    hintToast.classList.remove("is-visible");
    if (immediate) {
      hintToast.hidden = true;
    } else {
      window.setTimeout(() => {
        hintToast.hidden = true;
      }, 360);
    }
  };

  const showHint = (): void => {
    if (!hintToast || dismissedForSession || isUserSignedIn()) return;
    hintToast.hidden = false;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        hintToast.classList.add("is-visible");
      });
    });

    window.clearTimeout(hideTimer);
    // Auto-fade out gently after 20s for the current visit (never persisted for guests)
    hideTimer = window.setTimeout(() => {
      dismissedForSession = true;
      hideNow(false);
    }, 20000);
  };

  hintClose?.addEventListener("click", () => {
    dismissedForSession = true;
    hideNow(false);
  });

  return {
    syncWithAuth(signedIn: boolean): void {
      if (signedIn) {
        dismissedForSession = true;
        hideNow(true);
      } else {
        dismissedForSession = false;
        showHint();
      }
    },
  };
}

async function bootstrap(): Promise<void> {
  const sim = await WasmSimulation.load();
  const engine = new OrbitEngine(canvas, sim);
  const hintCtrl = createInteractionHintController();

  const ui = initLandingUi(engine, canvas, (signedIn) => {
    hintCtrl.syncWithAuth(signedIn);
  });

  let cycleIdx = 0;
  let lastSwitchAt = performance.now();
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const advanceFormation = (): void => {
    cycleIdx = (cycleIdx + 1) % CYCLE_SEQUENCE.length;
    engine.setFormation(CYCLE_SEQUENCE[cycleIdx].formation);
    lastSwitchAt = performance.now();
  };

  brandLink?.addEventListener("click", (e) => {
    e.preventDefault();
    if (ui.getPage() === "home") {
      advanceFormation();
    } else {
      ui.navigate("home", true);
    }
  });

  if (!reducedMotion) {
    window.setInterval(() => {
      if (document.hidden || ui.getPage() !== "home") return;
      const now = performance.now();
      const hold = CYCLE_SEQUENCE[cycleIdx].holdMs;
      if (now - lastSwitchAt >= hold && engine.msSinceLastInteraction >= 4500) {
        advanceFormation();
      }
    }, 500);
  }

  // Only start if home is active (initLandingUi already sets initial pause state)
  if (ui.getPage() === "home") {
    engine.start();
    ui.syncObstacles();
  }

  // Show interaction notification every time a signed-out visitor opens the site
  hintCtrl.syncWithAuth(isUserSignedIn());
}

void bootstrap();
