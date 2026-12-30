import { recordClientDiagnostic, recordPerfMetric } from "./observability.ts";

export interface OrbitWasmExports {
  memory: WebAssembly.Memory;
  sim_init: () => number;
  sim_pos_size_ptr: () => number;
  sim_shade_ptr: () => number;
  sim_anchors_ptr: () => number;
  sim_matrix_scratch_ptr: () => number;
  sim_clear_ui_rects: () => void;
  sim_add_ui_rect: (minX: number, minY: number, maxX: number, maxY: number) => void;
  sim_set_formation: (formationId: number) => void;
  sim_scatter_all: () => void;
  sim_pulse_at_screen: (
    sx: number,
    sy: number,
    strength: number,
    width: number,
    height: number,
    offX: number,
    offY: number
  ) => void;
  sim_step: (
    dt: number,
    time: number,
    morphElapsed: number,
    speedBoost: number,
    hoveredRing: number,
    hasCursor: number,
    mouseX: number,
    mouseY: number,
    mouseVx: number,
    mouseVy: number,
    width: number,
    height: number,
    offX: number,
    offY: number,
    reducedMotion: number
  ) => void;
}

export class WasmSimulation {
  readonly exports: OrbitWasmExports;
  readonly agentCount: number;

  private cachedBuffer: ArrayBuffer | null = null;
  private posSizeView!: Float32Array;
  private shadeView!: Float32Array;
  private anchorsView!: Float32Array;
  private matrixView!: Float32Array;

  private constructor(exports: OrbitWasmExports, agentCount: number) {
    this.exports = exports;
    this.agentCount = agentCount;
    this.syncMemoryViews();
  }

  static async load(url = `${import.meta.env.BASE_URL}orbit_sim.wasm`): Promise<WasmSimulation> {
    const t0 = performance.now();
    try {
      let instance: WebAssembly.Instance;
      const respPromise = fetch(url);
      if (typeof WebAssembly.instantiateStreaming === "function") {
        try {
          const streamed = await WebAssembly.instantiateStreaming(respPromise, {});
          instance = streamed.instance;
        } catch {
          const resp = await fetch(url);
          if (!resp.ok) {
            throw new Error(`Failed to fetch WASM module (${resp.status} ${resp.statusText})`);
          }
          const bytes = await resp.arrayBuffer();
          instance = (await WebAssembly.instantiate(bytes, {})).instance;
        }
      } else {
        const resp = await respPromise;
        if (!resp.ok) {
          throw new Error(`Failed to fetch WASM module (${resp.status} ${resp.statusText})`);
        }
        const bytes = await resp.arrayBuffer();
        instance = (await WebAssembly.instantiate(bytes, {})).instance;
      }
      const exports = instance.exports as unknown as OrbitWasmExports;
      const count = exports.sim_init();
      recordPerfMetric("wasmBootMs", performance.now() - t0);
      return new WasmSimulation(exports, count);
    } catch (err) {
      recordClientDiagnostic(
        {
          code: "ORBIT_WASM_BOOT_FAILED",
          severity: "fatal",
          subsystem: "wasm-sim",
          sourceFile: "src/wasm-sim.ts",
          summary: "Failed to load Rust/WASM particle engine.",
          rootCause: err instanceof Error ? err.message : "WASM instantiation failed",
          remediation: [
            "Ensure /orbit_sim.wasm is served with Content-Type: application/wasm.",
            "Verify CSP script-src includes 'wasm-unsafe-eval'.",
          ],
          context: { url },
        },
        true
      );
      throw err;
    }
  }

  private syncMemoryViews(): void {
    const buf = this.exports.memory.buffer;
    if (buf === this.cachedBuffer) return;
    this.cachedBuffer = buf;

    const posPtr = this.exports.sim_pos_size_ptr();
    const shadePtr = this.exports.sim_shade_ptr();
    const anchorsPtr = this.exports.sim_anchors_ptr();
    const matrixPtr = this.exports.sim_matrix_scratch_ptr();

    this.posSizeView = new Float32Array(buf, posPtr, this.agentCount * 4);
    this.shadeView = new Float32Array(buf, shadePtr, this.agentCount * 2);
    this.anchorsView = new Float32Array(buf, anchorsPtr, 9);
    this.matrixView = new Float32Array(buf, matrixPtr, 32);
  }

  writeObstacles(rects: ReadonlyArray<[number, number, number, number]>): void {
    this.exports.sim_clear_ui_rects();
    const n = Math.min(rects.length, 8);
    for (let i = 0; i < n; i++) {
      const [x0, y0, x1, y1] = rects[i];
      this.exports.sim_add_ui_rect(x0, y0, x1, y1);
    }
  }

  writeMatrices(view: Float32Array, viewProj: Float32Array): void {
    this.syncMemoryViews();
    this.matrixView.set(view, 0);
    this.matrixView.set(viewProj, 16);
  }

  get posSizeBuffer(): Float32Array {
    this.syncMemoryViews();
    return this.posSizeView;
  }

  get shadeBuffer(): Float32Array {
    this.syncMemoryViews();
    return this.shadeView;
  }

  get anchorsBuffer(): Float32Array {
    this.syncMemoryViews();
    return this.anchorsView;
  }
}
