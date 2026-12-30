import type { AnchorProjection, OrbitEngineCallbacks, OrbitFormation } from "./types.ts";
import { WasmSimulation } from "./wasm-sim.ts";
import { getTheme, subscribeTheme } from "./theme.ts";

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_quad;
layout(location = 1) in vec4 a_posSize; // xyz = world pos, w = base radius px
layout(location = 2) in vec2 a_shade;   // x = ao, y = hover glow [0..1]

uniform mat4 u_viewProj;
uniform mat4 u_view;
uniform vec2 u_resolution;
uniform vec2 u_cssResolution;
uniform vec2 u_screenOffset;
uniform float u_pointScale;
uniform vec3 u_cursor;
uniform vec3 u_pulse;
uniform float u_time;

out vec2 v_uv;
out vec3 v_surfaceDir;
out float v_ao;
out float v_glow;
out float v_worldLen;
out float v_blueHeat;

float triWave(float t) {
  return abs(fract(t) * 2.0 - 1.0) * 2.0 - 1.0;
}

void main() {
  vec4 world4 = vec4(a_posSize.xyz, 1.0);
  vec4 clipPos = u_viewProj * world4;
  clipPos.xy += u_screenOffset * clipPos.w;

  vec2 centerNdc = clipPos.xy / max(0.0001, clipPos.w);
  vec2 centerCss = vec2(centerNdc.x * 0.5 + 0.5, 0.5 - centerNdc.y * 0.5) * u_cssResolution;

  float pNoise = fract(sin(a_shade.x * 127.1 + a_posSize.w * 311.7) * 43758.5453) * 2.0 - 1.0;
  float hoverHeat = a_shade.y;

  float pulseHeat = 0.0;
  if (u_pulse.z < 0.72) {
    vec2 pDelta = centerCss - u_pulse.xy;
    float pd = length(pDelta);
    float pAng = atan(pDelta.y, pDelta.x) / 6.2831853 + 0.5;
    float pZz =
      triWave(pAng * 7.0 + 0.21) * 0.6 +
      triWave(pAng * 13.0 + 0.63) * 0.4;
    float ringR = u_pulse.z * 460.0 + pZz * 14.0 + pNoise * 8.0;
    float band = clamp(1.0 - abs(pd - ringR) / 54.0, 0.0, 1.0);
    float env = 1.0 - u_pulse.z / 0.72;
    pulseHeat = band * band * env * 0.78;
  }

  float pxRadius = max(0.65, a_posSize.w * u_pointScale);
  vec2 offsetNdc = a_quad * (pxRadius * 2.0 / u_resolution);
  clipPos.xy += offsetNdc * clipPos.w;

  gl_Position = clipPos;
  v_uv = a_quad;
  float worldLen = length(a_posSize.xyz);
  vec3 safeObjDir = worldLen > 0.01 ? (a_posSize.xyz / worldLen) : vec3(-0.35, 0.6, 0.7);
  v_surfaceDir = normalize(mat3(u_view) * safeObjDir);
  v_ao = a_shade.x;
  v_glow = 0.0;
  v_worldLen = worldLen;
  v_blueHeat = clamp(max(hoverHeat, pulseHeat), 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

uniform float u_lightMode;

in vec2 v_uv;
in vec3 v_surfaceDir;
in float v_ao;
in float v_glow;
in float v_worldLen;
in float v_blueHeat;

out vec4 fragColor;

void main() {
  float r2 = dot(v_uv, v_uv);
  if (r2 > 1.0) discard;

  float r = sqrt(r2);
  float nz = sqrt(1.0 - r2);
  vec3 N = normalize(vec3(v_uv.x, v_uv.y, nz));

  // Upper-left directional key light in camera-view space
  vec3 L = normalize(vec3(-0.46, 0.72, 0.62));
  float ndl = max(dot(N, L), 0.0);
  float microDiff = 0.36 + 0.64 * ndl;

  // Soft pearlescent specular highlight
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(N, H), 0.0), 18.0) * 0.28;

  // Macro planetary illumination using true outward surface normal in view space
  float macroDot = dot(v_surfaceDir, normalize(vec3(-0.42, 0.68, 0.60)));
  float macroShade = mix(0.24, 1.18, smoothstep(-0.38, 0.72, macroDot));

  // Keep dense inner core luminous so middle reads rich and tapers softly toward the rim
  float coreLift = 1.0 - smoothstep(0.15, 0.80, v_worldLen);
  macroShade = max(macroShade, coreLift * 0.92);

  // Keep orbital rings & outer filaments crisp and luminous
  if (v_worldLen > 1.06) {
    macroShade = max(macroShade, 0.88);
  }

  float rim = mix(0.60, 1.0, pow(nz, 0.52));
  float lum = (microDiff * v_ao * macroShade + spec * v_ao) * rim;

  // Dark mode: luminous warm-pearl micro-spheres
  vec3 darkShadow = vec3(0.58, 0.58, 0.60);
  vec3 darkLight  = vec3(0.99, 0.98, 0.95);
  vec3 darkBase   = mix(darkShadow, darkLight, clamp(lum, 0.0, 1.0)) * clamp(lum * 1.12, 0.14, 1.05);

  // Light mode: glossy obsidian black spheres with crisp specular glass glint + cool Fresnel rim
  vec3 obsDeep   = vec3(0.012, 0.015, 0.022);
  vec3 obsRim    = vec3(0.115, 0.130, 0.165);
  float obsShade = clamp(macroShade * 0.62 + microDiff * 0.38, 0.0, 1.0);
  float glossSpec = pow(max(dot(N, H), 0.0), 42.0) * (0.86 * nz) * v_ao;
  float fresnel   = pow(1.0 - nz, 2.5) * 0.22 * macroShade;
  vec3 lightBase  = mix(obsDeep, obsRim, obsShade) + vec3(0.90, 0.95, 1.0) * (glossSpec + fresnel);

  vec3 baseCol   = mix(darkBase, lightBase, u_lightMode);
  vec3 finalCol = baseCol;

  if (v_blueHeat > 0.004) {
    // Multi-stop deep sapphire -> rich deep cobalt -> luminous royal cobalt core (matching ORBIT wordmark)
    vec3 cEdge  = vec3(0.045, 0.118, 0.345); // deep midnight indigo feather
    vec3 cOuter = vec3(0.075, 0.188, 0.495); // rgb(19, 48, 126) deep midnight sapphire
    vec3 cMid   = vec3(0.114, 0.286, 0.678); // rgb(29, 73, 173) rich deep cobalt
    vec3 cInner = vec3(0.188, 0.447, 0.855); // rgb(48, 114, 218) royal cobalt core

    vec3 blueTint = mix(cEdge, cOuter, smoothstep(0.04, 0.32, v_blueHeat));
    blueTint = mix(blueTint, cMid, smoothstep(0.30, 0.66, v_blueHeat));
    blueTint = mix(blueTint, cInner, smoothstep(0.64, 0.96, v_blueHeat));

    float blueShade = mix(
      clamp(0.46 + 0.56 * lum, 0.34, 1.06),
      clamp(0.76 + 0.24 * microDiff, 0.68, 1.0),
      u_lightMode
    );
    vec3 blueLit = blueTint * blueShade + vec3(0.28, 0.54, 0.94) * glossSpec * mix(0.16, 0.32, u_lightMode);

    // Dark mode: gently attenuate bright white outer dots into cool slate-indigo before mixing blue
    // so the outer feather grades smoothly from white -> midnight slate -> deep sapphire -> royal cobalt
    float darkFeatherDim = mix(1.0, 0.46, smoothstep(0.015, 0.46, v_blueHeat) * (1.0 - u_lightMode));
    vec3 dampedBase = finalCol * mix(vec3(1.0), vec3(0.78, 0.84, 0.96), smoothstep(0.01, 0.35, v_blueHeat) * (1.0 - u_lightMode)) * darkFeatherDim;

    float blueMix = pow(smoothstep(0.012, 0.78, v_blueHeat), 0.88) * 0.96;
    finalCol = mix(dampedBase, blueLit, blueMix);
  }

  // Smooth anti-aliased sphere edge (enabled by Rust back-to-front radix sort)
  float alpha = 1.0 - smoothstep(0.84, 1.0, r);
  fragColor = vec4(finalCol, alpha);
}
`;

function perspectiveMat4(fovRad: number, aspect: number, near: number, far: number): Float32Array<ArrayBuffer> {
  const f = 1.0 / Math.tan(fovRad * 0.5);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function mulMat4(a: Float32Array<ArrayBuffer>, b: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function buildViewMat(yaw: number, pitch: number, dist: number): Float32Array<ArrayBuffer> {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const camX = dist * cp * sy;
  const camY = dist * sp;
  const camZ = dist * cp * cy;

  let zx = camX;
  let zy = camY;
  let zz = camZ;
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen;
  zy /= zLen;
  zz /= zLen;

  let rx = zz;
  let ry = 0;
  let rz = -zx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  const ux = zy * rz - zz * ry;
  const uy = zz * rx - zx * rz;
  const uz = zx * ry - zy * rx;

  return new Float32Array([
    rx, ux, zx, 0,
    ry, uy, zy, 0,
    rz, uz, zz, 0,
    -(rx * camX + ry * camY + rz * camZ),
    -(ux * camX + uy * camY + uz * camZ),
    -(zx * camX + zy * camY + zz * camZ),
    1,
  ]);
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("Failed to create shader");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(err || "Shader compile failed");
  }
  return sh;
}

const ANCHOR_IDS: readonly AnchorProjection["id"][] = ["ring-0", "ring-1", "ring-2"];

export class OrbitEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly sim: WasmSimulation;
  private readonly onAnchors: (anchors: AnchorProjection[]) => void;

  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private prog: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private posSizeBuf: WebGLBuffer | null = null;
  private shadeBuf: WebGLBuffer | null = null;

  private uViewProj: WebGLUniformLocation | null = null;
  private uView: WebGLUniformLocation | null = null;
  private uResolution: WebGLUniformLocation | null = null;
  private uCssResolution: WebGLUniformLocation | null = null;
  private uScreenOffset: WebGLUniformLocation | null = null;
  private uPointScale: WebGLUniformLocation | null = null;
  private uCursor: WebGLUniformLocation | null = null;
  private uPulse: WebGLUniformLocation | null = null;
  private uTime: WebGLUniformLocation | null = null;
  private uLightMode: WebGLUniformLocation | null = null;
  private isLight = getTheme() === "light";
  private unsubTheme: (() => void) | null = null;
  private scrollProgress = 0;
  private activeChapter = 0;

  private cursorGlow = 0;
  private pulseScreenX = -9999;
  private pulseScreenY = -9999;
  private pulseAge = 10;

  private activeFormation: OrbitFormation = 0;
  private readonly autoSpin = true;
  private hoveredRing = -1;
  private readonly reducedMotion: boolean;
  private lastUserInteractAt = 0;

  private yaw = -0.35;
  private pitch = 0.24;
  private targetYaw = -0.35;
  private targetPitch = 0.24;
  private camDist = 5.15;
  private targetCamDist = 5.15;
  private screenOffset: [number, number] = [0.60, 0.0];
  private targetScreenOffset: [number, number] = [0.60, 0.0];

  private mouseX = -9999;
  private mouseY = -9999;
  private mouseVx = 0;
  private mouseVy = 0;
  private pointerActive = false;
  private isDragging = false;
  private dragMoved = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private maxDpr = 1.5;
  private slowFrames = 0;
  private width = 1280;
  private height = 720;
  private dpr = 1;
  private time = 0;
  private morphElapsed = 10;
  private isRunning = false;
  private externalPaused = false;
  private rafId = 0;

  private lastView: Float32Array<ArrayBuffer> = new Float32Array(16);
  private lastViewProj: Float32Array<ArrayBuffer> = new Float32Array(16);

  constructor(canvas: HTMLCanvasElement, sim: WasmSimulation, callbacks: OrbitEngineCallbacks = {}) {
    this.canvas = canvas;
    this.sim = sim;
    this.onAnchors = callbacks.onAnchors ?? (() => {});
    this.unsubTheme = subscribeTheme((theme) => {
      this.isLight = theme === "light";
      if (this.gl) {
        if (this.isLight) this.gl.clearColor(0.9647, 0.9686, 0.9765, 1.0);
        else this.gl.clearColor(0.0157, 0.0157, 0.0235, 1.0);
      }
      if (this.reducedMotion) this.renderFrame(0.016);
    });
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.initContext();
    this.bindEvents();
    this.resize();
  }

  get agentCount(): number {
    return this.sim.agentCount;
  }

  private initContext(): void {
    const gl = this.canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: this.reducedMotion,
    });

    if (!gl) {
      this.gl = null;
      this.ctx2d = this.canvas.getContext("2d");
      return;
    }

    this.gl = gl;
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    if (!prog) throw new Error("Failed to create WebGL program");
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || "Program link failed");
    }
    this.prog = prog;

    this.uViewProj = gl.getUniformLocation(prog, "u_viewProj");
    this.uView = gl.getUniformLocation(prog, "u_view");
    this.uResolution = gl.getUniformLocation(prog, "u_resolution");
    this.uCssResolution = gl.getUniformLocation(prog, "u_cssResolution");
    this.uScreenOffset = gl.getUniformLocation(prog, "u_screenOffset");
    this.uPointScale = gl.getUniformLocation(prog, "u_pointScale");
    this.uCursor = gl.getUniformLocation(prog, "u_cursor");
    this.uPulse = gl.getUniformLocation(prog, "u_pulse");
    this.uTime = gl.getUniformLocation(prog, "u_time");
    this.uLightMode = gl.getUniformLocation(prog, "u_lightMode");

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    const quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const n = this.sim.agentCount;
    this.posSizeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posSizeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, n * 4 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    this.shadeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shadeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, n * 2 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);

    // Back-to-front painter's order sorted in Rust -> anti-aliased alpha blending with no gl_FragDepth overhead
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (this.isLight) gl.clearColor(0.9647, 0.9686, 0.9765, 1.0);
    else gl.clearColor(0.0157, 0.0157, 0.0235, 1.0);
  }

  private bindEvents(): void {
    window.addEventListener("resize", () => this.resize());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else if (!this.externalPaused) this.start();
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      // Middle-click (scroll-wheel press) -> Scatter & Reform
      if (e.button === 1) {
        e.preventDefault();
        this.lastUserInteractAt = performance.now();
        this.scatterAll();
        return;
      }
      if (e.button !== 0) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.lastUserInteractAt = performance.now();
      this.canvas.setPointerCapture(e.pointerId);
    });

    // Prevent browser autoscroll glyph on middle-click
    this.canvas.addEventListener("auxclick", (e) => {
      if (e.button === 1) e.preventDefault();
    });

    this.canvas.addEventListener("pointercancel", () => {
      this.isDragging = false;
    });

    window.addEventListener("pointermove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const nx = e.clientX - rect.left;
      const ny = e.clientY - rect.top;

      if (this.pointerActive) {
        const rawVx = Math.max(-2200, Math.min(2200, (nx - this.mouseX) * 60));
        const rawVy = Math.max(-2200, Math.min(2200, (ny - this.mouseY) * 60));
        this.mouseVx = this.mouseVx * 0.42 + rawVx * 0.58;
        this.mouseVy = this.mouseVy * 0.42 + rawVy * 0.58;
      }
      this.mouseX = nx;
      this.mouseY = ny;
      this.pointerActive = true;

      if (this.isDragging) {
        const dx = e.clientX - this.lastPointerX;
        const dy = e.clientY - this.lastPointerY;
        if (Math.hypot(dx, dy) > 3) this.dragMoved = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;

        this.targetYaw -= dx * 0.0048;
        this.targetPitch = Math.max(-1.05, Math.min(1.05, this.targetPitch + dy * 0.0042));
        this.lastUserInteractAt = performance.now();
      }
    });

    window.addEventListener("pointerup", (e) => {
      if (e.button !== 0 || !this.isDragging) return;
      this.isDragging = false;
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if not captured
      }
      if (!this.dragMoved && !this.reducedMotion) {
        this.lastUserInteractAt = performance.now();
        if (e.detail >= 3) {
          // Triple-click -> Scatter & Reform
          this.scatterAll();
        } else {
          this.pulseAtScreen(e.clientX, e.clientY, 1.0);
        }
      }
    });

    this.canvas.addEventListener("pointerleave", () => {
      this.pointerActive = false;
      this.mouseVx = 0;
      this.mouseVy = 0;
    });

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) return;
        e.preventDefault();
        this.targetCamDist = Math.max(2.6, Math.min(5.6, this.targetCamDist + e.deltaY * 0.0014));
      },
      { passive: false }
    );
  }

  resize(): void {
    const vw = Math.round(window.innerWidth);
    const vh = Math.round(window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr, 4096 / Math.max(1, vh));
    this.width = vw;
    this.height = vh;

    this.canvas.width = Math.round(vw * this.dpr);
    this.canvas.height = Math.round(vh * this.dpr);
    this.gl?.viewport(0, 0, this.canvas.width, this.canvas.height);

    this.updateCameraLayout();
    if (this.reducedMotion) {
      this.renderFrame(0.016);
    }
  }

  private updateCameraLayout(): void {
    const isWideCardChapter = this.activeChapter >= 1 && this.activeChapter <= 3;

    // On desktop Chapters 1-3, shift the planet smoothly right so wide showcase cards breathe;
    // keep Chapters 0 (Hero) and 4 (ORBIT finale) centered in the right 40% zone.
    if (this.width >= 1024) {
      this.targetScreenOffset = isWideCardChapter ? [0.94, 0.0] : [0.60, 0.0];
      this.targetCamDist = isWideCardChapter ? 5.6 : 5.15;
    } else if (this.width >= 860) {
      this.targetScreenOffset = isWideCardChapter ? [0.84, 0.0] : [0.56, 0.0];
      this.targetCamDist = isWideCardChapter ? 5.65 : 5.25;
    } else {
      this.targetScreenOffset = [0.0, -0.34];
      this.targetCamDist = 4.85;
    }
  }

  setScrollProgress(progress: number): void {
    const clamped = Math.max(0, Math.min(1, progress));
    this.scrollProgress = clamped;
  }

  setActiveChapter(chapter: number): void {
    const clean = Math.max(0, Math.min(4, Math.round(chapter)));
    if (clean === this.activeChapter) return;
    this.activeChapter = clean;
    this.updateCameraLayout();
  }

  setObstacles(rects: ReadonlyArray<[number, number, number, number]>): void {
    this.sim.writeObstacles(rects);
  }

  setPaused(paused: boolean): void {
    this.externalPaused = paused;
    if (paused) {
      this.stop();
    } else if (!document.hidden) {
      this.start();
    }
  }

  get msSinceLastInteraction(): number {
    return performance.now() - this.lastUserInteractAt;
  }

  setFormation(formationId: OrbitFormation): void {
    if (formationId === this.activeFormation) return;
    this.activeFormation = formationId;
    this.sim.exports.sim_set_formation(formationId);
    this.morphElapsed = 0;
  }

  pulseAtScreen(sx: number, sy: number, strength = 1.0): void {
    if (this.reducedMotion) return;
    const rect = this.canvas.getBoundingClientRect();
    this.pulseScreenX = sx - rect.left;
    this.pulseScreenY = sy - rect.top;
    this.pulseAge = 0;

    this.sim.writeMatrices(this.lastView, this.lastViewProj);
    this.sim.exports.sim_pulse_at_screen(
      sx,
      sy,
      strength,
      this.width,
      this.height,
      this.screenOffset[0],
      this.screenOffset[1]
    );
  }

  scatterAll(): void {
    if (this.reducedMotion) return;
    this.sim.exports.sim_scatter_all();
  }

  private stepSimulation(dt: number): void {
    this.time += dt;
    this.morphElapsed += dt;
    this.pulseAge = Math.min(10, this.pulseAge + dt);
    const targetGlow = this.pointerActive && !this.isDragging ? 1 : 0;
    this.cursorGlow += (targetGlow - this.cursorGlow) * Math.min(1, dt * 8.5);

    if (this.autoSpin && !this.isDragging && !this.reducedMotion) {
      this.targetYaw += dt * 0.055;
    }

    let parallaxYaw = 0;
    let parallaxPitch = 0;
    if (this.pointerActive && !this.isDragging && !this.reducedMotion) {
      parallaxYaw = (this.mouseX / this.width - 0.5) * 0.09;
      parallaxPitch = -(this.mouseY / this.height - 0.5) * 0.07;
    }

    const scrollYaw = this.scrollProgress * 0.65;
    const scrollPitch = Math.sin(this.scrollProgress * Math.PI) * 0.14;

    const camEase = Math.min(1, dt * 3.8);
    const offsetEase = Math.min(1, dt * 4.4);
    this.yaw += (this.targetYaw + parallaxYaw + scrollYaw - this.yaw) * camEase;
    this.pitch += (this.targetPitch + parallaxPitch + scrollPitch - this.pitch) * camEase;
    this.camDist += (this.targetCamDist - this.camDist) * offsetEase;
    this.screenOffset[0] += (this.targetScreenOffset[0] - this.screenOffset[0]) * offsetEase;
    this.screenOffset[1] += (this.targetScreenOffset[1] - this.screenOffset[1]) * offsetEase;

    const aspect = this.width / Math.max(1, this.height);
    const proj = perspectiveMat4((36 * Math.PI) / 180, aspect, 0.2, 20.0);
    const view = buildViewMat(this.yaw, this.pitch, this.camDist);
    const viewProj = mulMat4(proj, view);
    this.lastView = view;
    this.lastViewProj = viewProj;

    const speedBoost = 1.0;
    const hasCursor = this.pointerActive && !this.isDragging && !this.reducedMotion ? 1 : 0;

    this.sim.writeMatrices(view, viewProj);
    this.sim.exports.sim_step(
      dt,
      this.time,
      this.morphElapsed,
      speedBoost,
      this.hoveredRing,
      hasCursor,
      this.mouseX,
      this.mouseY,
      this.mouseVx,
      this.mouseVy,
      this.width,
      this.height,
      this.screenOffset[0],
      this.screenOffset[1],
      this.reducedMotion ? 1 : 0
    );

    const vDecay = Math.exp(-dt * 9.5);
    this.mouseVx *= vDecay;
    this.mouseVy *= vDecay;

    const rawAnchors = this.sim.anchorsBuffer;
    const anchors: AnchorProjection[] = ANCHOR_IDS.map((id, idx) => ({
      id,
      xPct: rawAnchors[idx * 3],
      yPct: rawAnchors[idx * 3 + 1],
      visible: rawAnchors[idx * 3 + 2] > 0.5,
    }));
    this.onAnchors(anchors);
  }

  private renderFrame(dt: number): void {
    this.stepSimulation(dt);

    if (!this.gl || !this.prog || !this.vao) {
      this.render2DFallback();
      return;
    }

    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);

    gl.uniformMatrix4fv(this.uViewProj, false, this.lastViewProj);
    gl.uniformMatrix4fv(this.uView, false, this.lastView);
    gl.uniform2f(this.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.uCssResolution, this.width, this.height);
    gl.uniform2f(this.uScreenOffset, this.screenOffset[0], this.screenOffset[1]);

    const baseScale = Math.min(1.65, Math.max(0.75, this.height / 860)) * this.dpr * 1.48;
    gl.uniform1f(this.uPointScale, baseScale);
    gl.uniform3f(this.uCursor, this.mouseX, this.mouseY, this.cursorGlow);
    gl.uniform3f(this.uPulse, this.pulseScreenX, this.pulseScreenY, this.pulseAge);
    gl.uniform1f(this.uTime, this.time);
    gl.uniform1f(this.uLightMode, this.isLight ? 1.0 : 0.0);

    // Zero-copy upload directly from Rust/WASM linear memory
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posSizeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sim.posSizeBuffer);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.shadeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sim.shadeBuffer);

    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.sim.agentCount);
    gl.bindVertexArray(null);
  }

  private render2DFallback(): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    ctx.fillStyle = this.isLight ? "#f6f7f9" : "#040406";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const vp = this.lastViewProj;
    const offX = this.screenOffset[0];
    const offY = this.screenOffset[1];
    const buf = this.sim.posSizeBuffer;
    ctx.fillStyle = this.isLight ? "#111827" : "#e5e7eb";
    for (let i = 0; i < this.sim.agentCount; i += 2) {
      const i4 = i * 4;
      const x = buf[i4];
      const y = buf[i4 + 1];
      const z = buf[i4 + 2];
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (cw <= 0.1) continue;
      const cx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw + offX;
      const cy = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw + offY;
      const sx = (cx * 0.5 + 0.5) * this.canvas.width;
      const sy = (1 - (cy * 0.5 + 0.5)) * this.canvas.height;
      const r = buf[i4 + 3] * this.dpr * 1.1;
      ctx.fillRect(sx, sy, r, r);
    }
  }

  private syncThemeClear(): void {
    this.isLight = getTheme() === "light";
    if (this.gl) {
      if (this.isLight) this.gl.clearColor(0.9647, 0.9686, 0.9765, 1.0);
      else this.gl.clearColor(0.0157, 0.0157, 0.0235, 1.0);
    }
  }

  start(): void {
    this.syncThemeClear();
    if (this.isRunning) return;
    if (this.reducedMotion) {
      this.renderFrame(0.016);
      return;
    }
    this.isRunning = true;
    let last = performance.now();

    const loop = (now: number): void => {
      if (!this.isRunning) return;
      const rawDt = (now - last) / 1000;
      last = now;
      const dt = Math.min(rawDt, 1 / 30);

      if (rawDt > 0.04) {
        this.slowFrames++;
        if (this.slowFrames > 20 && this.maxDpr > 1.0) {
          this.maxDpr = Math.max(1.0, this.maxDpr - 0.25);
          this.slowFrames = 0;
          this.resize();
        }
      } else {
        this.slowFrames = Math.max(0, this.slowFrames - 1);
      }

      this.renderFrame(dt);
      this.rafId = requestAnimationFrame(loop);
    };

    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    this.isRunning = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  destroy(): void {
    this.stop();
    this.unsubTheme?.();
    this.unsubTheme = null;
  }
}
