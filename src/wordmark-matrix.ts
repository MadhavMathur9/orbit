import { getTheme } from './theme.ts';

export interface WordmarkMatrixController {
  start: () => void;
  stop: () => void;
  rebuild: () => void;
}

const TAU = Math.PI * 2;
const MAX_PULSES = 4;
const HEAT_STEPS = 24;
const BASE_BUCKETS = 3; // 0: emboss shadow, 1: emboss mid, 2: emboss highlight
const BUCKET_COUNT = BASE_BUCKETS + HEAT_STEPS;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function triWave(t: number): number {
  const f = t - Math.floor(t);
  return Math.abs(f * 2 - 1) * 2 - 1;
}

function buildBucketStyles(lightMode: boolean): readonly string[] {
  const styles: string[] = lightMode
    ? [
        'rgba(22, 26, 34, 0.92)', // 0: obsidian ORBIT shadow ink
        'rgba(11, 14, 20, 0.97)', // 1: obsidian ORBIT mid-body
        'rgba(4, 6, 10, 1.0)',    // 2: pure glossy obsidian highlight
      ]
    : [
        'rgba(202, 204, 214, 0.68)', // 0: embossed ORBIT lower/shadow
        'rgba(232, 233, 242, 0.86)', // 1: embossed ORBIT mid-body
        'rgba(248, 248, 254, 0.98)', // 2: embossed ORBIT crisp top highlight
      ];

  // Exact 4-stop deep sapphire -> rich deep cobalt -> royal cobalt palette from orbit-engine.ts FRAG_SRC
  const cEdge: [number, number, number] = [0.045, 0.118, 0.345];
  const cOuter: [number, number, number] = [0.075, 0.188, 0.495];
  const cMid: [number, number, number] = [0.114, 0.286, 0.678];
  const cInner: [number, number, number] = [0.188, 0.447, 0.855];

  const baseCol: [number, number, number] = lightMode
    ? [0.045, 0.055, 0.078]
    : [0.91, 0.915, 0.945];

  const blueShade = lightMode ? 0.91 : 0.95;
  const specLift = lightMode ? 0.042 : 0.022;

  for (let s = 0; s < HEAT_STEPS; s++) {
    const heat = 0.014 + ((s + 0.5) / HEAT_STEPS) * (1.0 - 0.014);

    const t1 = smoothstep(0.04, 0.32, heat);
    const t2 = smoothstep(0.30, 0.66, heat);
    const t3 = smoothstep(0.64, 0.96, heat);

    let br = mix(cEdge[0], cOuter[0], t1);
    let bg = mix(cEdge[1], cOuter[1], t1);
    let bb = mix(cEdge[2], cOuter[2], t1);

    br = mix(br, cMid[0], t2);
    bg = mix(bg, cMid[1], t2);
    bb = mix(bb, cMid[2], t2);

    br = mix(br, cInner[0], t3);
    bg = mix(bg, cInner[1], t3);
    bb = mix(bb, cInner[2], t3);

    const litR = br * blueShade + 0.28 * specLift;
    const litG = bg * blueShade + 0.54 * specLift;
    const litB = bb * blueShade + 0.94 * specLift;

    let dR = baseCol[0];
    let dG = baseCol[1];
    let dB = baseCol[2];

    if (!lightMode) {
      // Exact dark-mode feather damping from orbit-engine.ts: white -> midnight slate -> deep sapphire -> royal cobalt
      const featherDim = mix(1.0, 0.46, smoothstep(0.015, 0.46, heat));
      const coolT = smoothstep(0.01, 0.35, heat);
      dR *= mix(1.0, 0.78, coolT) * featherDim;
      dG *= mix(1.0, 0.84, coolT) * featherDim;
      dB *= mix(1.0, 0.96, coolT) * featherDim;
    }

    const blueMix = Math.pow(smoothstep(0.012, 0.78, heat), 0.88) * 0.96;
    const r = Math.round(clamp(mix(dR, litR, blueMix), 0, 1) * 255);
    const g = Math.round(clamp(mix(dG, litG, blueMix), 0, 1) * 255);
    const b = Math.round(clamp(mix(dB, litB, blueMix), 0, 1) * 255);
    const a = lightMode ? 1.0 : Number(mix(0.88, 1.0, smoothstep(0.04, 0.5, heat)).toFixed(3));
    styles.push(a >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a})`);
  }

  return styles;
}

const DARK_BUCKET_STYLES: readonly string[] = buildBucketStyles(false);
const LIGHT_BUCKET_STYLES: readonly string[] = buildBucketStyles(true);

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function createWordmarkMatrix(canvas: HTMLCanvasElement): WordmarkMatrixController {
  const maybeCtx = canvas.getContext('2d', { alpha: true });
  if (!maybeCtx) {
    return {
      start: () => undefined,
      stop: () => undefined,
      rebuild: () => undefined,
    };
  }
  const ctx: CanvasRenderingContext2D = maybeCtx;

  const offscreen = document.createElement('canvas');
  const offCtx = offscreen.getContext('2d', { willReadFrequently: true });

  let width = 0;
  let height = 0;
  let dpr = 1;
  let builtWithMichroma = false;
  let rafId = 0;
  let running = false;
  let lastTime = 0;
  let elapsed = 0;

  let pointerX = -9999;
  let pointerY = -9999;
  let pointerVx = 0;
  let pointerVy = 0;
  let pointerActive = false;

  // Click / tap kinetic shockwave pool
  const pulseX = new Float32Array(MAX_PULSES);
  const pulseY = new Float32Array(MAX_PULSES);
  const pulseAge = new Float32Array(MAX_PULSES);
  const pulseActive = new Uint8Array(MAX_PULSES);
  let pulseHead = 0;

  // ORBIT embossed letter dots (settled permanently in ORBIT)
  let dotCount = 0;
  let hx = new Float32Array(0);
  let hy = new Float32Array(0);
  let dx = new Float32Array(0);
  let dy = new Float32Array(0);
  let dvx = new Float32Array(0);
  let dvy = new Float32Array(0);
  let dr = new Float32Array(0);
  let dTargetR = new Float32Array(0);
  let dSeed = new Float32Array(0);
  let dEmboss = new Float32Array(0);
  let dHeat = new Float32Array(0);

  // Pre-allocated zero-allocation draw buckets
  const bx: Float32Array[] = [];
  const by: Float32Array[] = [];
  const br: Float32Array[] = [];
  const bLen = new Int32Array(BUCKET_COUNT);
  for (let b = 0; b < BUCKET_COUNT; b++) {
    bx.push(new Float32Array(0));
    by.push(new Float32Array(0));
    br.push(new Float32Array(0));
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function allocateBuckets(capacity: number): void {
    for (let b = 0; b < BUCKET_COUNT; b++) {
      bx[b] = new Float32Array(capacity);
      by[b] = new Float32Array(capacity);
      br[b] = new Float32Array(capacity);
      bLen[b] = 0;
    }
  }

  function pushBucket(b: number, x: number, y: number, r: number): void {
    const idx = bLen[b];
    bx[b][idx] = x;
    by[b][idx] = y;
    br[b][idx] = r;
    bLen[b] = idx + 1;
  }

  function rebuild(): void {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(canvas.clientWidth || rect.width || window.innerWidth));
    const h = Math.max(180, Math.round(canvas.clientHeight || rect.height || 260));
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    width = w;
    height = h;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    if (!offCtx) return;
    offscreen.width = w;
    offscreen.height = h;
    offCtx.clearRect(0, 0, w, h);

    // Brand Michroma geometric typeface (loaded natively at weight 400)
    const gutter = Math.max(24, w * 0.06);
    const contentW = Math.min(w - gutter * 2, 1120);
    const word = 'ORBIT';
    const fontFamily = '"Michroma", sans-serif';
    builtWithMichroma = document.fonts ? document.fonts.check('400 48px "Michroma"') : true;

    let fontSize = Math.min(h * 0.56, contentW * 0.195);
    let tracking = fontSize * 0.14;
    offCtx.font = `400 ${fontSize}px ${fontFamily}`;

    const widths: number[] = new Array(word.length);
    let totalW = 0;
    for (let i = 0; i < word.length; i++) {
      const m = offCtx.measureText(word[i]).width;
      widths[i] = m;
      totalW += m + (i < word.length - 1 ? tracking : 0);
    }

    if (totalW > contentW * 0.9) {
      fontSize *= (contentW * 0.9) / totalW;
      tracking = fontSize * 0.14;
      offCtx.font = `400 ${fontSize}px ${fontFamily}`;
      totalW = 0;
      for (let i = 0; i < word.length; i++) {
        const m = offCtx.measureText(word[i]).width;
        widths[i] = m;
        totalW += m + (i < word.length - 1 ? tracking : 0);
      }
    }

    offCtx.fillStyle = '#FFFFFF';
    offCtx.strokeStyle = '#FFFFFF';
    offCtx.lineWidth = Math.max(2.2, fontSize * 0.062);
    offCtx.lineJoin = 'round';
    offCtx.textAlign = 'center';
    offCtx.textBaseline = 'middle';

    let cursorX = w * 0.5 - totalW * 0.5;
    const centerY = h * 0.5;
    for (let i = 0; i < word.length; i++) {
      const charX = cursorX + widths[i] * 0.5;
      offCtx.fillText(word[i], charX, centerY);
      offCtx.strokeText(word[i], charX, centerY);
      cursorX += widths[i] + tracking;
    }

    const img = offCtx.getImageData(0, 0, w, h).data;
    const step = w < 640 ? 3.2 : 3.8;
    const letterRadius = step * 0.42;
    const nextRand = createRng(918731);

    const ptsX: number[] = [];
    const ptsY: number[] = [];
    const ptsR: number[] = [];
    const ptsEmboss: number[] = [];

    const padX = 12;
    const padY = 12;
    for (let py = padY; py < h - padY; py += step) {
      const rowOffset = (Math.round(py / step) & 1) === 1 ? step * 0.48 : 0;
      for (let px = padX + rowOffset; px < w - padX; px += step) {
        const ix = Math.round(px);
        const iy = Math.round(py);
        if (ix < 0 || ix >= w || iy < 0 || iy >= h) continue;
        const alpha = img[(iy * w + ix) * 4 + 3];
        if (alpha > 95) {
          const jx = (nextRand() - 0.5) * 1.1;
          const jy = (nextRand() - 0.5) * 1.1;
          ptsX.push(px + jx);
          ptsY.push(py + jy);
          ptsR.push(letterRadius * (0.86 + nextRand() * 0.28));

          const relY = clamp((py - (centerY - fontSize * 0.45)) / Math.max(1, fontSize * 0.9), 0, 1);
          const upAlpha = iy > 2 ? img[((iy - 2) * w + ix) * 4 + 3] : 0;
          const downAlpha = iy < h - 3 ? img[((iy + 2) * w + ix) * 4 + 3] : 0;
          const rimLift = upAlpha < 90 ? 0.22 : downAlpha < 90 ? -0.18 : 0;
          ptsEmboss.push(clamp(0.84 - relY * 0.26 + rimLift + (nextRand() - 0.5) * 0.1, 0.35, 1.0));
        }
      }
    }

    dotCount = ptsX.length;
    hx = new Float32Array(dotCount);
    hy = new Float32Array(dotCount);
    dx = new Float32Array(dotCount);
    dy = new Float32Array(dotCount);
    dvx = new Float32Array(dotCount);
    dvy = new Float32Array(dotCount);
    dr = new Float32Array(dotCount);
    dTargetR = new Float32Array(dotCount);
    dSeed = new Float32Array(dotCount);
    dEmboss = new Float32Array(dotCount);
    dHeat = new Float32Array(dotCount);

    for (let i = 0; i < dotCount; i++) {
      hx[i] = ptsX[i];
      hy[i] = ptsY[i];
      dx[i] = ptsX[i];
      dy[i] = ptsY[i];
      dr[i] = ptsR[i];
      dTargetR[i] = ptsR[i];
      dEmboss[i] = ptsEmboss[i];
      dSeed[i] = nextRand();
    }

    allocateBuckets(dotCount);
  }

  function step(dt: number): void {
    elapsed += dt;
    const h = height;
    const scale = clamp(width / 580, 0.72, 1.15);

    // Match planet smoothed velocity wake & cursor phase (crates/orbit-sim/src/lib.rs)
    const mvSpeed = Math.hypot(pointerVx, pointerVy);
    const mvNorm = Math.min(1, mvSpeed / 900);
    const mvxU = mvSpeed > 18 ? pointerVx / mvSpeed : 0;
    const mvyU = mvSpeed > 18 ? pointerVy / mvSpeed : 0;
    const cursorPhase = pointerX * 0.0085 - pointerY * 0.0065;

    const repelBase = 76 * scale;
    const heatBase = 104 * scale;
    const heatMaxR = 205 * scale;
    const heatMaxRSq = heatMaxR * heatMaxR;

    // Advance active click shockwave pulses (0.72s envelope matching planet u_pulse)
    for (let p = 0; p < MAX_PULSES; p++) {
      if (pulseActive[p]) {
        pulseAge[p] += dt;
        if (pulseAge[p] > 0.72) {
          pulseActive[p] = 0;
        }
      }
    }

    // Update embossed ORBIT dots (gentle breathing + planet-matched hover wake & color dynamics + click shockwaves)
    for (let i = 0; i < dotCount; i++) {
      const s = dSeed[i];
      const homeX = hx[i];
      const homeY = hy[i];

      let x = dx[i];
      let y = dy[i];

      dr[i] += (dTargetR[i] - dr[i]) * Math.min(1, dt * 4.5);

      const jitterX =
        Math.sin(elapsed * 2.9 + s * 43.0) * 1.15 + Math.cos(elapsed * 5.1 + s * 19.0) * 0.45;
      const jitterY =
        Math.cos(elapsed * 3.3 + s * 31.0) * 1.15 + Math.sin(elapsed * 5.8 + s * 23.0) * 0.45;
      const targetX = homeX + jitterX;
      const targetY = homeY + jitterY;

      const k = 32;
      const damp = 7.6;
      dvx[i] += ((targetX - x) * k - dvx[i] * damp) * dt;
      dvy[i] += ((targetY - y) * k - dvy[i] * damp) * dt;

      // Planet-identical dynamic mouse-reactive boundary, velocity wake stretch & per-dot jitter
      let targetHeat = 0;
      if (pointerActive) {
        const pdx = x - pointerX;
        const pdy = y - pointerY;
        const distSq = pdx * pdx + pdy * pdy;
        if (distSq < heatMaxRSq && distSq > 0.001) {
          const dist = Math.sqrt(distSq);
          const ang = Math.atan2(pdy, pdx);

          const wob =
            Math.sin(ang * 3.0 + elapsed * 0.65) * 0.14 +
            Math.cos(ang * 5.0 - elapsed * 0.50) * 0.10 +
            Math.sin(ang * 8.0 + elapsed * 0.85) * 0.06;
          const pJitter = (s - 0.5) * 0.30;
          const localRepel = Math.max(38 * scale, repelBase * (0.94 + wob + pJitter));

          let repelF = 0;
          if (dist < localRepel) {
            const f = 1 - dist / localRepel;
            repelF = f;
            const f2 = f * f;
            const nx = pdx / dist;
            const ny = pdy / dist;
            const push = (460 + s * 220) * f2 * dt;
            dvx[i] += nx * push + pointerVx * 0.24 * f2 * dt;
            dvy[i] += ny * push + pointerVy * 0.24 * f2 * dt;
          }

          const along = (pdx * mvxU + pdy * mvyU) / dist;
          const hWob =
            Math.sin(ang * 3.0 + elapsed * 0.75 + cursorPhase) * 0.16 +
            Math.cos(ang * 5.0 - elapsed * 0.60 - cursorPhase * 0.8) * 0.11 +
            Math.sin(ang * 8.0 + elapsed * 1.05 + cursorPhase * 1.3) * 0.07;
          const wakeStretch = Math.max(0, -along) * mvNorm * (46 * scale);
          const leadBias = Math.max(0, along) * mvNorm * (11 * scale);
          const pHeatJitter = (s - 0.5) * (34 * scale);
          const heatRadius = Math.max(
            46 * scale,
            heatBase * (1 + hWob) + wakeStretch - leadBias + pHeatJitter
          );
          if (dist < heatRadius) {
            const hf = clamp(1 - dist / heatRadius, 0, 1);
            targetHeat = Math.max(targetHeat, Math.pow(hf, 1.25));
          }
          if (repelF > 0) {
            targetHeat = Math.max(targetHeat, Math.min(1, repelF * 1.15));
          }
        }
      }

      // Expanding zigzag click shockwaves across ORBIT (matching planet VERT_SRC pulse ring)
      for (let p = 0; p < MAX_PULSES; p++) {
        if (!pulseActive[p]) continue;
        const pdx = x - pulseX[p];
        const pdy = y - pulseY[p];
        const dist = Math.sqrt(pdx * pdx + pdy * pdy) || 1;
        const pAng = Math.atan2(pdy, pdx) / TAU + 0.5;
        const pZz =
          triWave(pAng * 7.0 + 0.21) * 0.6 +
          triWave(pAng * 13.0 + 0.63) * 0.4;
        const pNoise = s * 2 - 1;
        const ringR = pulseAge[p] * 420 + pZz * 11 + pNoise * 6;
        const band = clamp(1 - Math.abs(dist - ringR) / 42, 0, 1);
        if (band > 0) {
          const env = 1 - pulseAge[p] / 0.72;
          const impulse = band * env * 480 * dt;
          dvx[i] += (pdx / dist) * impulse;
          dvy[i] += (pdy / dist) * impulse;
          targetHeat = Math.max(targetHeat, band * band * env * 0.85);
        }
      }

      // Asymmetric warm-up + velocity-held per-particle cool-down trail (exact planet dynamics)
      const curH = dHeat[i];
      if (targetHeat > curH) {
        const warmRate = Math.min(1, dt * 15.0);
        dHeat[i] = curH + (targetHeat - curH) * warmRate;
      } else if (curH > 0.0005) {
        const dotSpeed = Math.hypot(dvx[i], dvy[i]);
        const speedHold = Math.min(0.45, dotSpeed * 0.0028);
        const coolSpeed = (2.5 + s * 2.5) * (1 - speedHold);
        const coolRate = Math.min(1, dt * coolSpeed);
        dHeat[i] = Math.max(0, curH + (targetHeat - curH) * coolRate);
      } else {
        dHeat[i] = 0;
      }

      x += dvx[i] * dt;
      y += dvy[i] * dt;

      const dPad = 3 + dr[i];
      const dTop = dPad;
      const dBot = h - dPad;
      if (y <= dTop) {
        y = Math.min(dBot, dTop + (dTop - y));
        dvy[i] = Math.max(Math.abs(dvy[i]), 85);
      } else if (y >= dBot) {
        y = Math.max(dTop, dBot - (y - dBot));
        dvy[i] = -Math.max(Math.abs(dvy[i]), 85);
      }

      dx[i] = x;
      dy[i] = y;
    }

    const vDecay = Math.exp(-dt * 9.5);
    pointerVx *= vDecay;
    pointerVy *= vDecay;
  }

  function pushHeatedBucket(heat: number, emboss: number, x: number, y: number, r: number): void {
    // Subtle per-dot emboss modulation inside heated field (mirrors planet lum shading inside blueLit)
    const embossBias = (emboss - 0.72) * 0.07 * smoothstep(0.015, 0.30, heat);
    const hVal = clamp(heat + embossBias, 0.014, 1.0);
    const t = (hVal - 0.014) / (1.0 - 0.014);
    const idx = clamp(Math.floor(t * HEAT_STEPS), 0, HEAT_STEPS - 1);
    pushBucket(BASE_BUCKETS + idx, x, y, r);
  }

  function render(): void {
    const w = width;
    const h = height;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    for (let b = 0; b < BUCKET_COUNT; b++) {
      bLen[b] = 0;
    }

    // Bucket embossed ORBIT dots with smooth 24-stop planet heat feathering
    for (let i = 0; i < dotCount; i++) {
      const heat = dHeat[i];
      const emboss = dEmboss[i];
      if (heat > 0.012) {
        pushHeatedBucket(heat, emboss, dx[i], dy[i], dr[i]);
      } else if (emboss >= 0.76) {
        pushBucket(2, dx[i], dy[i], dr[i]);
      } else if (emboss >= 0.56) {
        pushBucket(1, dx[i], dy[i], dr[i]);
      } else {
        pushBucket(0, dx[i], dy[i], dr[i]);
      }
    }

    const styles = getTheme() === 'light' ? LIGHT_BUCKET_STYLES : DARK_BUCKET_STYLES;

    // Flush each bucket in a single batched path/fill call
    for (let b = 0; b < BUCKET_COUNT; b++) {
      const len = bLen[b];
      if (len === 0) continue;
      ctx.fillStyle = styles[b];
      ctx.beginPath();
      const xs = bx[b];
      const ys = by[b];
      const rs = br[b];
      for (let i = 0; i < len; i++) {
        const px = xs[i];
        const py = ys[i];
        const pr = rs[i];
        ctx.moveTo(px + pr, py);
        ctx.arc(px, py, pr, 0, TAU);
      }
      ctx.fill();
    }
  }

  function syncMetricsIfNeeded(): void {
    const cw = Math.round(canvas.clientWidth);
    const ch = Math.round(canvas.clientHeight);
    const sizeMismatch = cw > 10 && ch > 10 && (Math.abs(cw - width) > 1 || Math.abs(ch - height) > 1);
    const fontNowReady = !builtWithMichroma && Boolean(document.fonts?.check('400 48px "Michroma"'));
    if (sizeMismatch || fontNowReady) {
      rebuild();
    }
  }

  function loop(now: number): void {
    if (!running) return;
    syncMetricsIfNeeded();
    const rawDt = lastTime ? (now - lastTime) * 0.001 : 1 / 60;
    lastTime = now;
    const dt = Math.min(rawDt, 0.05);

    step(dt);
    render();
    rafId = window.requestAnimationFrame(loop);
  }

  function toCanvasCoords(e: PointerEvent): [number, number] {
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? width / rect.width : 1;
    const scaleY = rect.height > 0 ? height / rect.height : 1;
    return [(e.clientX - rect.left) * scaleX, (e.clientY - rect.top) * scaleY];
  }

  function onPointerMove(e: PointerEvent): void {
    if (!running && !reducedMotion) return;
    syncMetricsIfNeeded();
    const [cx, cy] = toCanvasCoords(e);
    const margin = 120;
    const nearWordmark =
      cx >= -margin && cx <= width + margin && cy >= -margin && cy <= height + margin;

    if (!nearWordmark) {
      pointerActive = false;
      pointerVx = 0;
      pointerVy = 0;
      return;
    }

    if (pointerActive) {
      const rawVx = clamp((cx - pointerX) * 60, -2200, 2200);
      const rawVy = clamp((cy - pointerY) * 60, -2200, 2200);
      pointerVx = pointerVx * 0.42 + rawVx * 0.58;
      pointerVy = pointerVy * 0.42 + rawVy * 0.58;
    }
    pointerX = cx;
    pointerY = cy;
    pointerActive = true;
    if (reducedMotion) {
      step(0.016);
      render();
    }
  }

  function onPointerLeave(): void {
    pointerActive = false;
    pointerVx = 0;
    pointerVy = 0;
    if (reducedMotion) {
      for (let i = 0; i < dotCount; i++) dHeat[i] = 0;
      render();
    }
  }

  function onPointerDown(e: PointerEvent): void {
    syncMetricsIfNeeded();
    const [cx, cy] = toCanvasCoords(e);
    pointerX = cx;
    pointerY = cy;
    pointerActive = true;

    const slot = pulseHead;
    pulseHead = (pulseHead + 1) % MAX_PULSES;
    pulseX[slot] = cx;
    pulseY[slot] = cy;
    pulseAge[slot] = 0;
    pulseActive[slot] = 1;

    const radiusSq = 115 * 115;
    for (let i = 0; i < dotCount; i++) {
      const pdx = dx[i] - cx;
      const pdy = dy[i] - cy;
      const distSq = pdx * pdx + pdy * pdy;
      if (distSq < radiusSq) {
        const dist = Math.sqrt(distSq) || 1;
        const falloff = 1 - dist / 115;
        const kick = falloff * 540;
        dvx[i] += (pdx / dist) * kick;
        dvy[i] += (pdy / dist) * kick;
        dHeat[i] = Math.max(dHeat[i], falloff);
      }
    }

    if (reducedMotion) {
      render();
    }
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('blur', onPointerLeave);
  canvas.addEventListener('pointerdown', onPointerDown);

  rebuild();

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      const cw = Math.round(canvas.clientWidth);
      const ch = Math.round(canvas.clientHeight);
      if (cw > 10 && ch > 10 && (Math.abs(cw - width) > 1 || Math.abs(ch - height) > 1)) {
        rebuild();
        render();
      }
    });
    ro.observe(canvas);
  }

  if (document.fonts) {
    const onFontsLoaded = (): void => {
      rebuild();
      render();
    };
    void document.fonts.load('400 72px "Michroma"', 'ORBIT').then(onFontsLoaded).catch(() => undefined);
    void document.fonts.ready.then(onFontsLoaded);
    document.fonts.addEventListener?.('loadingdone', onFontsLoaded);
  }

  return {
    start: () => {
      if (reducedMotion) {
        render();
        return;
      }
      if (running) return;
      running = true;
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(loop);
    },
    stop: () => {
      running = false;
      pointerActive = false;
      pointerVx = 0;
      pointerVy = 0;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
    rebuild: () => {
      rebuild();
      render();
    },
  };
}
