mod formations;
mod noise;

use core::cell::UnsafeCell;
use formations::{
    build_constellation, build_harmonic_gyro, build_kepler_corona, build_orb, build_ring_specs,
    make_orbit_basis, FormationData, RingSpec, TOTAL_AGENTS,
};
use noise::Rng;

struct WasmCell<T>(UnsafeCell<T>);
unsafe impl<T> Sync for WasmCell<T> {}

impl<T> WasmCell<T> {
    const fn new(v: T) -> Self {
        Self(UnsafeCell::new(v))
    }
    #[allow(clippy::mut_from_ref)]
    unsafe fn get_mut(&self) -> &mut T {
        &mut *self.0.get()
    }
    unsafe fn get_ref(&self) -> &T {
        &*self.0.get()
    }
}

static SIM: WasmCell<Option<SimState>> = WasmCell::new(None);
static MATRIX_SCRATCH: WasmCell<[f32; 32]> = WasmCell::new([0.0; 32]);
static OBSTACLES_SCRATCH: WasmCell<[f32; 32]> = WasmCell::new([0.0; 32]);
static OBSTACLE_COUNT: WasmCell<u32> = WasmCell::new(0);

struct SimState {
    rings: [RingSpec; 4],
    axes: [[f32; 3]; 6],
    formations: [FormationData; 4], // 0: orb, 1: constellation, 2: spiral_vortex, 3: harmonic_gyro

    cur_pos: Vec<f32>,
    vel: Vec<f32>,
    target_pos: Vec<f32>,
    cur_size: Vec<f32>,
    target_size: Vec<f32>,
    cur_ao: Vec<f32>,
    target_ao: Vec<f32>,
    group: Vec<u8>,
    orbit_speed: Vec<f32>,
    delay: Vec<f32>,
    vary: Vec<f32>,
    blue_heat: Vec<f32>,
    ring_glow: [f32; 6],

    // Scratch buffers for O(N) diagonal morph sort & O(N) depth radix sort
    morph_src_idx: Vec<u32>,
    morph_dst_idx: Vec<u32>,
    morph_src_key: Vec<f32>,
    morph_dst_key: Vec<f32>,

    depth_keys: Vec<u16>,
    order_a: Vec<u32>,
    order_b: Vec<u32>,

    // Contiguous zero-copy GPU upload buffers (read directly from JS via WASM memory)
    gpu_pos_size: Vec<f32>, // TOTAL_AGENTS * 4
    gpu_shade: Vec<f32>,    // TOTAL_AGENTS * 2
    anchors_out: [f32; 9],  // 3 * (xPct, yPct, visible)

    rng: Rng,
}

impl SimState {
    fn new() -> Self {
        let rings = build_ring_specs();
        let disc_basis = make_orbit_basis(0.22, 0.92, 0.32);
        let axes = [
            [0.0, 1.0, 0.0],
            rings[0].basis.n,
            rings[1].basis.n,
            rings[2].basis.n,
            rings[3].basis.n,
            disc_basis.n,
        ];

        let orb = build_orb(&rings);
        let constellation = build_constellation(&rings, &disc_basis);
        let corona = build_kepler_corona(&rings);
        let gyro = build_harmonic_gyro(&rings);

        let mut rng = Rng::new(20261226);
        let mut delay = vec![0.0_f32; TOTAL_AGENTS];
        let mut vary = vec![0.0_f32; TOTAL_AGENTS];
        for i in 0..TOTAL_AGENTS {
            delay[i] = rng.next_f32() * 0.24;
            vary[i] = rng.next_f32();
        }

        let cur_pos = orb.pos.clone();
        let target_pos = orb.pos.clone();
        let cur_size = orb.size.clone();
        let target_size = orb.size.clone();
        let cur_ao = orb.ao.clone();
        let target_ao = orb.ao.clone();
        let group = orb.group.clone();
        let orbit_speed = orb.orbit_speed.clone();

        let order_a: Vec<u32> = (0..TOTAL_AGENTS as u32).collect();
        let order_b = vec![0_u32; TOTAL_AGENTS];

        Self {
            rings,
            axes,
            formations: [orb, constellation, corona, gyro],
            cur_pos,
            vel: vec![0.0_f32; TOTAL_AGENTS * 3],
            target_pos,
            cur_size,
            target_size,
            cur_ao,
            target_ao,
            group,
            orbit_speed,
            delay,
            vary,
            blue_heat: vec![0.0_f32; TOTAL_AGENTS],
            ring_glow: [0.0; 6],
            morph_src_idx: (0..TOTAL_AGENTS as u32).collect(),
            morph_dst_idx: (0..TOTAL_AGENTS as u32).collect(),
            morph_src_key: vec![0.0_f32; TOTAL_AGENTS],
            morph_dst_key: vec![0.0_f32; TOTAL_AGENTS],
            depth_keys: vec![0_u16; TOTAL_AGENTS],
            order_a,
            order_b,
            gpu_pos_size: vec![0.0_f32; TOTAL_AGENTS * 4],
            gpu_shade: vec![0.0_f32; TOTAL_AGENTS * 2],
            anchors_out: [0.0_f32; 9],
            rng,
        }
    }

    fn set_formation(&mut self, formation_id: usize) {
        let f = &self.formations[formation_id.min(3)];
        for i in 0..TOTAL_AGENTS {
            self.morph_src_idx[i] = i as u32;
            self.morph_dst_idx[i] = i as u32;
            let i3 = i * 3;
            self.morph_src_key[i] = self.cur_pos[i3]
                + self.cur_pos[i3 + 1] * 0.42
                + self.cur_pos[i3 + 2] * 0.25
                + (self.rng.next_f32() - 0.5) * 0.18;
            self.morph_dst_key[i] = f.pos[i3]
                + f.pos[i3 + 1] * 0.42
                + f.pos[i3 + 2] * 0.25
                + (self.rng.next_f32() - 0.5) * 0.18;
        }

        let src_key = &self.morph_src_key;
        let dst_key = &self.morph_dst_key;
        self.morph_src_idx
            .sort_unstable_by(|&a, &b| src_key[a as usize].total_cmp(&src_key[b as usize]));
        self.morph_dst_idx
            .sort_unstable_by(|&a, &b| dst_key[a as usize].total_cmp(&dst_key[b as usize]));

        for k in 0..TOTAL_AGENTS {
            let s = self.morph_src_idx[k] as usize;
            let d = self.morph_dst_idx[k] as usize;
            let s3 = s * 3;
            let d3 = d * 3;

            self.target_pos[s3] = f.pos[d3];
            self.target_pos[s3 + 1] = f.pos[d3 + 1];
            self.target_pos[s3 + 2] = f.pos[d3 + 2];
            self.target_size[s] = f.size[d];
            self.target_ao[s] = f.ao[d];
            self.group[s] = f.group[d];
            self.orbit_speed[s] = f.orbit_speed[d];
            self.delay[s] = self.rng.next_f32() * 0.24;
        }
    }

    fn pulse_at_screen(
        &mut self,
        sx: f32,
        sy: f32,
        strength: f32,
        width: f32,
        height: f32,
        off_x: f32,
        off_y: f32,
        vp: &[f32; 16],
    ) {
        let radius_px = 190.0 * strength;
        let r2_max = radius_px * radius_px;

        for i in 0..TOTAL_AGENTS {
            let i3 = i * 3;
            let x = self.cur_pos[i3];
            let y = self.cur_pos[i3 + 1];
            let z = self.cur_pos[i3 + 2];

            let cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
            if cw <= 0.05 {
                continue;
            }
            let cx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw + off_x;
            let cy = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw + off_y;

            let px = (cx * 0.5 + 0.5) * width;
            let py = (1.0 - (cy * 0.5 + 0.5)) * height;
            let dx = px - sx;
            let dy = py - sy;
            let d2 = dx * dx + dy * dy;

            if d2 < r2_max {
                let falloff = 1.0 - d2.sqrt() / radius_px;
                let len = (x * x + y * y + z * z).sqrt().max(1.0e-5);
                let burst = (1.6 + self.vary[i] * 2.1) * falloff * strength;
                self.vel[i3] += (x / len) * burst + (self.rng.next_f32() - 0.5) * 0.5;
                self.vel[i3 + 1] += (y / len) * burst + (self.rng.next_f32() - 0.5) * 0.5;
                self.vel[i3 + 2] += (z / len) * burst + (self.rng.next_f32() - 0.5) * 0.5;
                self.blue_heat[i] = self.blue_heat[i].max((falloff * 0.96).min(1.0));
            }
        }
    }

    fn scatter_all(&mut self) {
        for i in 0..TOTAL_AGENTS {
            let i3 = i * 3;
            let x = self.cur_pos[i3];
            let y = self.cur_pos[i3 + 1];
            let z = self.cur_pos[i3 + 2];
            let len = (x * x + y * y + z * z).sqrt().max(1.0e-5);
            let impulse = 1.9 + self.vary[i] * 2.6;
            self.vel[i3] += (x / len) * impulse + (self.rng.next_f32() - 0.5) * 1.4;
            self.vel[i3 + 1] += (y / len) * impulse + (self.rng.next_f32() - 0.5) * 1.4;
            self.vel[i3 + 2] += (z / len) * impulse + (self.rng.next_f32() - 0.5) * 1.4;
        }
    }

    /// 2-pass 8-bit O(N) radix sort (back-to-front by view-space Z) so WebGL can render
    /// anti-aliased spheres without expensive per-fragment `gl_FragDepth` stalls.
    fn sort_back_to_front(&mut self) {
        let mut counts_lo = [0_u32; 256];
        let mut counts_hi = [0_u32; 256];

        for i in 0..TOTAL_AGENTS {
            let k = self.depth_keys[i];
            counts_lo[(k & 0xFF) as usize] += 1;
            counts_hi[((k >> 8) & 0xFF) as usize] += 1;
        }

        let mut sum_lo = 0_u32;
        let mut sum_hi = 0_u32;
        for b in 0..256 {
            let c_lo = counts_lo[b];
            counts_lo[b] = sum_lo;
            sum_lo += c_lo;

            let c_hi = counts_hi[b];
            counts_hi[b] = sum_hi;
            sum_hi += c_hi;
        }

        // Pass 1: low byte
        for i in 0..TOTAL_AGENTS {
            let k = self.depth_keys[i];
            let bucket = (k & 0xFF) as usize;
            let dst = counts_lo[bucket] as usize;
            counts_lo[bucket] += 1;
            self.order_a[dst] = i as u32;
        }

        // Pass 2: high byte
        for &idx in &self.order_a {
            let k = self.depth_keys[idx as usize];
            let bucket = ((k >> 8) & 0xFF) as usize;
            let dst = counts_hi[bucket] as usize;
            counts_hi[bucket] += 1;
            self.order_b[dst] = idx;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn step(
        &mut self,
        dt: f32,
        time: f32,
        morph_elapsed: f32,
        speed_boost: f32,
        hovered_ring: i32,
        has_cursor: bool,
        mouse_x: f32,
        mouse_y: f32,
        mouse_vx: f32,
        mouse_vy: f32,
        width: f32,
        height: f32,
        off_x: f32,
        off_y: f32,
        reduced_motion: bool,
        view: &[f32; 16],
        vp: &[f32; 16],
        obstacles: &[f32; 32],
        obstacle_count: usize,
    ) {
        let glow_ease = (dt * 7.5).min(1.0);
        for g in 0..6 {
            let target = if hovered_ring >= 0 && g as i32 == hovered_ring + 1 {
                1.0
            } else {
                0.0
            };
            self.ring_glow[g] += (target - self.ring_glow[g]) * glow_ease;
        }

        let repel_px = 115.0_f32;

        let right_x = view[0];
        let right_y = view[4];
        let right_z = view[8];
        let up_x = view[1];
        let up_y = view[5];
        let up_z = view[9];

        // Row 2 of view matrix -> viewZ for fast back-to-front depth key
        let vz0 = view[2];
        let vz1 = view[6];
        let vz2 = view[10];
        let vz3 = view[14];

        let m0 = vp[0];
        let m4 = vp[4];
        let m8 = vp[8];
        let m12 = vp[12];
        let m1 = vp[1];
        let m5 = vp[5];
        let m9 = vp[9];
        let m13 = vp[13];
        let m3 = vp[3];
        let m7 = vp[7];
        let m11 = vp[11];
        let m15 = vp[15];

        let lerp_rate = (dt * 6.5).min(1.0);

        let mv_speed = (mouse_vx * mouse_vx + mouse_vy * mouse_vy).sqrt();
        let mv_norm = (mv_speed / 900.0).min(1.0);
        let (mvx_u, mvy_u) = if mv_speed > 18.0 {
            (mouse_vx / mv_speed, mouse_vy / mv_speed)
        } else {
            (0.0, 0.0)
        };
        let cursor_phase = mouse_x * 0.0085 - mouse_y * 0.0065;

        for i in 0..TOTAL_AGENTS {
            let i3 = i * 3;
            let g = self.group[i] as usize;
            let mut tx = self.target_pos[i3];
            let mut ty = self.target_pos[i3 + 1];
            let mut tz = self.target_pos[i3 + 2];

            // Unique irrational phases per particle for organic independent motion
            let p1 = self.vary[i] * 6.2831853;
            let p2 = self.delay[i] * 26.1799;
            let p3 = (i as f32) * 1.6180339;

            // Advance base orbital/circulation motion (planet uses 5 crossing axes; rings use their plane axis)
            let spd = self.orbit_speed[i];
            if spd != 0.0 && !reduced_motion {
                let boost = if g > 0 && self.ring_glow[g] > 0.05 {
                    1.0 + self.ring_glow[g] * 1.35
                } else {
                    1.0
                };
                // Natural speed pulsation & clumping along the path
                let pulse = 1.0 + 0.36 * (time * (0.85 + self.vary[i] * 1.35) + p2).sin();
                let d_theta = spd * speed_boost * boost * pulse * dt;
                let c = d_theta.cos();
                let s = d_theta.sin();
                let ax = if g == 0 {
                    self.axes[(i % 5) + 1]
                } else {
                    self.axes[g]
                };
                let (kx, ky, kz) = (ax[0], ax[1], ax[2]);
                let dot = kx * tx + ky * ty + kz * tz;
                let cx = ky * tz - kz * ty;
                let cy = kz * tx - kx * tz;
                let cz = kx * ty - ky * tx;

                tx = tx * c + cx * s + kx * dot * (1.0 - c);
                ty = ty * c + cy * s + ky * dot * (1.0 - c);
                tz = tz * c + cz * s + kz * dot * (1.0 - c);

                self.target_pos[i3] = tx;
                self.target_pos[i3 + 1] = ty;
                self.target_pos[i3 + 2] = tz;
            }

            if reduced_motion {
                self.cur_pos[i3] = tx;
                self.cur_pos[i3 + 1] = ty;
                self.cur_pos[i3 + 2] = tz;
                self.cur_size[i] = self.target_size[i];
                self.cur_ao[i] = self.target_ao[i];
                self.blue_heat[i] = 0.0;
            } else {
                // Independent per-particle random 3D wandering / micro-turbulence
                let w1 = (time * (1.35 + self.vary[i] * 1.25) + p1 + p3 * 0.13).sin();
                let w2 = (time * (1.71 + self.vary[i] * 1.15) + p2 + p3 * 0.27).cos();
                let w3 = (time * (1.11 + self.vary[i] * 1.45) + p1 * 1.7 + p2 * 0.6).sin();

                let (gx, gy, gz) = if g == 0 {
                    // Project flutter tangentially on the outer shell so the circular planet edge stays sharp
                    // while interior & surface beads visibly swim and wander organically
                    let len2 = tx * tx + ty * ty + tz * tz;
                    let len = len2.sqrt().max(1e-4);
                    let amp = if len < 0.72 { 0.028 } else { 0.017 };
                    let dx = w1 * amp;
                    let dy = w2 * amp;
                    let dz = w3 * amp;
                    let ux = tx / len;
                    let uy = ty / len;
                    let uz = tz / len;
                    let rad_comp = (dx * ux + dy * uy + dz * uz) * (if len < 0.72 { 0.45 } else { 0.92 });
                    (tx + dx - ux * rad_comp, ty + dy - uy * rad_comp, tz + dz - uz * rad_comp)
                } else {
                    // Ring & dust beads weave organically in 3D inside/around the track
                    let amp = 0.026;
                    (tx + w1 * amp, ty + w2 * amp, tz + w3 * amp)
                };

                let mut x = self.cur_pos[i3];
                let mut y = self.cur_pos[i3 + 1];
                let mut z = self.cur_pos[i3 + 2];
                let mut vx = self.vel[i3];
                let mut vy = self.vel[i3 + 1];
                let mut vz = self.vel[i3 + 2];

                let local_t = (morph_elapsed - self.delay[i]).max(0.0);
                let progress = (local_t / 1.25).min(1.0);
                let spring = (18.0 + self.vary[i] * 14.0) + progress * 34.0;
                let damp = 7.2 + progress * 3.8;

                let dx = gx - x;
                let dy = gy - y;
                let dz = gz - z;

                let mut ax = dx * spring;
                let mut ay = dy * spring;
                let mut az = dz * spring;

                if progress < 0.98 {
                    let swirl = (1.0 - progress) * 4.2 * (self.vary[i] - 0.3);
                    ax += -dz * swirl;
                    az += dx * swirl;
                }

                let mut target_heat = 0.0_f32;

                if has_cursor || obstacle_count > 0 {
                    let cw = m3 * x + m7 * y + m11 * z + m15;
                    if cw > 0.1 {
                        let ndc_x = (m0 * x + m4 * y + m8 * z + m12) / cw + off_x;
                        let ndc_y = (m1 * x + m5 * y + m9 * z + m13) / cw + off_y;
                        let sx = (ndc_x * 0.5 + 0.5) * width;
                        let sy = (1.0 - (ndc_y * 0.5 + 0.5)) * height;

                        if has_cursor {
                            let pdx = sx - mouse_x;
                            let pdy = sy - mouse_y;
                            let dist2 = pdx * pdx + pdy * pdy;
                            let heat_max_r = 245.0_f32;

                            if dist2 < heat_max_r * heat_max_r && dist2 > 0.001 {
                                let dist = dist2.sqrt();
                                let ang = pdy.atan2(pdx);
                                let wob = (ang * 3.0 + time * 0.65).sin() * 0.14
                                    + (ang * 5.0 - time * 0.50).cos() * 0.10
                                    + (ang * 8.0 + time * 0.85).sin() * 0.06;
                                let p_jitter = (self.vary[i] - 0.5) * 0.30;
                                let local_repel = (repel_px * (0.94 + wob + p_jitter)).max(54.0);

                                let mut repel_f = 0.0_f32;
                                if dist < local_repel {
                                    let f = 1.0 - dist / local_repel;
                                    repel_f = f;
                                    let f2 = f * f;
                                    let nx = pdx / dist;
                                    let ny = -pdy / dist;

                                    let push = (13.5 + self.vary[i] * 6.5) * f2;
                                    ax += (right_x * nx + up_x * ny) * push + right_x * (mouse_vx * 0.0045 * f2);
                                    ay += (right_y * nx + up_y * ny) * push + up_y * (-mouse_vy * 0.0045 * f2);
                                    az += (right_z * nx + up_z * ny) * push;
                                }

                                let along = (pdx * mvx_u + pdy * mvy_u) / dist;
                                let h_wob = (ang * 3.0 + time * 0.75 + cursor_phase).sin() * 0.16
                                    + (ang * 5.0 - time * 0.60 - cursor_phase * 0.8).cos() * 0.11
                                    + (ang * 8.0 + time * 1.05 + cursor_phase * 1.3).sin() * 0.07;
                                let wake_stretch = (-along).max(0.0) * mv_norm * 56.0;
                                let lead_bias = along.max(0.0) * mv_norm * 14.0;
                                let p_heat_jitter = (self.vary[i] - 0.5) * 44.0;
                                let heat_radius = (152.0 * (1.0 + h_wob) + wake_stretch - lead_bias + p_heat_jitter).max(68.0);
                                if dist < heat_radius {
                                    let hf = (1.0 - dist / heat_radius).clamp(0.0, 1.0);
                                    target_heat = target_heat.max(hf.powf(1.25));
                                }
                                if repel_f > 0.0 {
                                    target_heat = target_heat.max((repel_f * 1.15).min(1.0));
                                }
                            }
                        }

                        if obstacle_count > 0 {
                            let pad = 38.0_f32;
                            for o in 0..obstacle_count {
                                let o4 = o * 4;
                                let x0 = obstacles[o4];
                                let y0 = obstacles[o4 + 1];
                                let x1 = obstacles[o4 + 2];
                                let y1 = obstacles[o4 + 3];

                                if sx < x0 - pad || sx > x1 + pad || sy < y0 - pad || sy > y1 + pad {
                                    continue;
                                }

                                let cx = sx.clamp(x0, x1);
                                let cy = sy.clamp(y0, y1);
                                let pdx = sx - cx;
                                let pdy = sy - cy;
                                let d2 = pdx * pdx + pdy * pdy;

                                if d2 > 0.001 {
                                    let dist = d2.sqrt();
                                    let f = (1.0 - dist / pad).max(0.0);
                                    let f2 = f * f;
                                    let nx = pdx / dist;
                                    let ny = -pdy / dist;
                                    let push = (16.0 + self.vary[i] * 5.5) * f2;
                                    ax += (right_x * nx + up_x * ny) * push;
                                    ay += (right_y * nx + up_y * ny) * push;
                                    az += (right_z * nx + up_z * ny) * push;
                                } else {
                                    // Inside rect: push toward nearest edge blended with radial from box center
                                    let d_left = sx - x0;
                                    let d_right = x1 - sx;
                                    let d_top = sy - y0;
                                    let d_bot = y1 - sy;
                                    let mut enx = -1.0_f32;
                                    let mut eny = 0.0_f32;
                                    let mut min_d = d_left;
                                    if d_right < min_d {
                                        min_d = d_right;
                                        enx = 1.0;
                                        eny = 0.0;
                                    }
                                    if d_top < min_d {
                                        min_d = d_top;
                                        enx = 0.0;
                                        eny = 1.0; // screen top -> +world up
                                    }
                                    if d_bot < min_d {
                                        enx = 0.0;
                                        eny = -1.0; // screen bottom -> -world up
                                    }

                                    let bx = (x0 + x1) * 0.5;
                                    let by = (y0 + y1) * 0.5;
                                    let rdx = sx - bx;
                                    let rdy = by - sy;
                                    let rlen = (rdx * rdx + rdy * rdy).sqrt().max(1.0);
                                    let rnx = rdx / rlen;
                                    let rny = rdy / rlen;

                                    let mut nx = enx * 0.72 + rnx * 0.28;
                                    let mut ny = eny * 0.72 + rny * 0.28;
                                    let nlen = (nx * nx + ny * ny).sqrt().max(1e-4);
                                    nx /= nlen;
                                    ny /= nlen;

                                    let push = 24.0 + self.vary[i] * 7.0;
                                    ax += (right_x * nx + up_x * ny) * push;
                                    ay += (right_y * nx + up_y * ny) * push;
                                    az += (right_z * nx + up_z * ny) * push;
                                }
                            }
                        }
                    }
                }

                let damp_factor = (-damp * dt).exp();
                vx = (vx + ax * dt) * damp_factor;
                vy = (vy + ay * dt) * damp_factor;
                vz = (vz + az * dt) * damp_factor;

                x += vx * dt;
                y += vy * dt;
                z += vz * dt;

                self.cur_pos[i3] = x;
                self.cur_pos[i3 + 1] = y;
                self.cur_pos[i3 + 2] = z;
                self.vel[i3] = vx;
                self.vel[i3 + 1] = vy;
                self.vel[i3 + 2] = vz;

                self.cur_size[i] += (self.target_size[i] - self.cur_size[i]) * lerp_rate;
                self.cur_ao[i] += (self.target_ao[i] - self.cur_ao[i]) * lerp_rate;

                let cur_h = self.blue_heat[i];
                if target_heat > cur_h {
                    let warm_rate = (dt * 15.0).min(1.0);
                    self.blue_heat[i] = cur_h + (target_heat - cur_h) * warm_rate;
                } else if cur_h > 0.0005 {
                    let speed_hold = ((vx * vx + vy * vy + vz * vz).sqrt() * 0.18).min(0.45);
                    let cool_speed = (2.5 + self.vary[i] * 2.5) * (1.0 - speed_hold);
                    let cool_rate = (dt * cool_speed).min(1.0);
                    self.blue_heat[i] = (cur_h + (target_heat - cur_h) * cool_rate).max(0.0);
                } else {
                    self.blue_heat[i] = 0.0;
                }
            }

            // Compute viewZ for back-to-front radix sort
            let view_z = vz0 * self.cur_pos[i3]
                + vz1 * self.cur_pos[i3 + 1]
                + vz2 * self.cur_pos[i3 + 2]
                + vz3;
            let clamped = view_z.clamp(-8.0, 0.0);
            self.depth_keys[i] = ((clamped + 8.0) * (65535.0 / 8.0)) as u16;
        }

        // O(N) back-to-front radix sort + pack contiguous GPU arrays
        self.sort_back_to_front();

        for (slot, &agent_u32) in self.order_b.iter().enumerate() {
            let i = agent_u32 as usize;
            let i3 = i * 3;
            let g = self.group[i] as usize;
            let glow = if g > 0 { self.ring_glow[g] } else { 0.0 };
            let size_boost = if glow > 0.01 { 1.0 + glow * 0.45 } else { 1.0 };

            let s4 = slot * 4;
            let s2 = slot * 2;
            self.gpu_pos_size[s4] = self.cur_pos[i3];
            self.gpu_pos_size[s4 + 1] = self.cur_pos[i3 + 1];
            self.gpu_pos_size[s4 + 2] = self.cur_pos[i3 + 2];
            self.gpu_pos_size[s4 + 3] = self.cur_size[i] * size_boost;

            self.gpu_shade[s2] = self.cur_ao[i];
            self.gpu_shade[s2 + 1] = self.blue_heat[i];
        }

        // Project 3 anchor nodes for floating .tag cards
        let anchor_phases = [0.65_f32, 2.35_f32, -1.15_f32];
        for r in 0..3 {
            let spec = &self.rings[r];
            let ang = anchor_phases[r] + (time * 0.28 + r as f32 * 2.1).sin() * 0.16;
            let u = spec.basis.u;
            let v = spec.basis.v;
            let rad = spec.radius + 0.06;
            let wx = (u[0] * ang.cos() + v[0] * ang.sin()) * rad;
            let wy = (u[1] * ang.cos() + v[1] * ang.sin()) * rad;
            let wz = (u[2] * ang.cos() + v[2] * ang.sin()) * rad;

            let cw = m3 * wx + m7 * wy + m11 * wz + m15;
            let ndc_x = (m0 * wx + m4 * wy + m8 * wz + m12) / cw + off_x;
            let ndc_y = (m1 * wx + m5 * wy + m9 * wz + m13) / cw + off_y;
            let px_pct = ((ndc_x * 0.5 + 0.5) * 100.0).clamp(24.0, 84.0);
            let py_pct = ((1.0 - (ndc_y * 0.5 + 0.5)) * 100.0).clamp(18.0, 82.0);

            self.anchors_out[r * 3] = px_pct;
            self.anchors_out[r * 3 + 1] = py_pct;
            self.anchors_out[r * 3 + 2] = if cw > 0.2 { 1.0 } else { 0.0 };
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_init() -> u32 {
    unsafe {
        *SIM.get_mut() = Some(SimState::new());
    }
    TOTAL_AGENTS as u32
}

#[no_mangle]
pub extern "C" fn sim_pos_size_ptr() -> *const f32 {
    unsafe {
        SIM.get_ref()
            .as_ref()
            .map_or(core::ptr::null(), |s| s.gpu_pos_size.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn sim_shade_ptr() -> *const f32 {
    unsafe {
        SIM.get_ref()
            .as_ref()
            .map_or(core::ptr::null(), |s| s.gpu_shade.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn sim_anchors_ptr() -> *const f32 {
    unsafe {
        SIM.get_ref()
            .as_ref()
            .map_or(core::ptr::null(), |s| s.anchors_out.as_ptr())
    }
}

#[no_mangle]
pub extern "C" fn sim_set_formation(formation_id: u32) {
    unsafe {
        if let Some(sim) = SIM.get_mut().as_mut() {
            sim.set_formation(formation_id as usize);
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_scatter_all() {
    unsafe {
        if let Some(sim) = SIM.get_mut().as_mut() {
            sim.scatter_all();
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_matrix_scratch_ptr() -> *mut f32 {
    unsafe { MATRIX_SCRATCH.get_mut().as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn sim_clear_ui_rects() {
    unsafe {
        *OBSTACLE_COUNT.get_mut() = 0;
    }
}

#[no_mangle]
pub extern "C" fn sim_add_ui_rect(min_x: f32, min_y: f32, max_x: f32, max_y: f32) {
    unsafe {
        let count = *OBSTACLE_COUNT.get_ref() as usize;
        if count < 8 {
            let buf = OBSTACLES_SCRATCH.get_mut();
            let o4 = count * 4;
            buf[o4] = min_x;
            buf[o4 + 1] = min_y;
            buf[o4 + 2] = max_x;
            buf[o4 + 3] = max_y;
            *OBSTACLE_COUNT.get_mut() = (count + 1) as u32;
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_pulse_at_screen(
    sx: f32,
    sy: f32,
    strength: f32,
    width: f32,
    height: f32,
    off_x: f32,
    off_y: f32,
) {
    unsafe {
        if let Some(sim) = SIM.get_mut().as_mut() {
            let scratch = MATRIX_SCRATCH.get_ref();
            let vp: [f32; 16] = scratch[16..32].try_into().unwrap();
            sim.pulse_at_screen(sx, sy, strength, width, height, off_x, off_y, &vp);
        }
    }
}

#[no_mangle]
pub extern "C" fn sim_step(
    dt: f32,
    time: f32,
    morph_elapsed: f32,
    speed_boost: f32,
    hovered_ring: i32,
    has_cursor: u32,
    mouse_x: f32,
    mouse_y: f32,
    mouse_vx: f32,
    mouse_vy: f32,
    width: f32,
    height: f32,
    off_x: f32,
    off_y: f32,
    reduced_motion: u32,
) {
    unsafe {
        if let Some(sim) = SIM.get_mut().as_mut() {
            let scratch = MATRIX_SCRATCH.get_ref();
            let view: [f32; 16] = scratch[0..16].try_into().unwrap();
            let vp: [f32; 16] = scratch[16..32].try_into().unwrap();
            let obstacles = OBSTACLES_SCRATCH.get_ref();
            let obstacle_count = (*OBSTACLE_COUNT.get_ref()).min(8) as usize;
            sim.step(
                dt,
                time,
                morph_elapsed,
                speed_boost,
                hovered_ring,
                has_cursor != 0,
                mouse_x,
                mouse_y,
                mouse_vx,
                mouse_vy,
                width,
                height,
                off_x,
                off_y,
                reduced_motion != 0,
                &view,
                &vp,
                obstacles,
                obstacle_count,
            );
        }
    }
}
