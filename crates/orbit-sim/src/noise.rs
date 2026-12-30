/// Deterministic Mulberry32 PRNG + fast 3D value noise / ridged FBM
/// for sculpting planetary relief and curl filaments in WASM.

pub struct Rng {
    state: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    #[inline]
    pub fn next_f32(&mut self) -> f32 {
        self.state = self.state.wrapping_add(0x6D2B79F5);
        let mut t = self.state ^ (self.state >> 15);
        t = t.wrapping_mul(1 | self.state);
        t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
        let out = t ^ (t >> 14);
        (out as f32) * (1.0 / 4294967296.0)
    }
}

#[inline]
fn hash3(ix: i32, iy: i32, iz: i32) -> f32 {
    let mut n = ix
        .wrapping_mul(374761393)
        .wrapping_add(iy.wrapping_mul(668265263))
        .wrapping_add(iz.wrapping_mul(1274126177));
    n ^= n >> 13;
    n = n.wrapping_mul(1274126177);
    let u = (n ^ (n >> 16)) as u32;
    (u as f32) * (1.0 / 4294967295.0)
}

#[inline]
fn fade(t: f32) -> f32 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

#[inline]
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline]
fn floor_i32(x: f32) -> i32 {
    let i = x as i32;
    if (i as f32) > x {
        i - 1
    } else {
        i
    }
}

pub fn noise3(x: f32, y: f32, z: f32) -> f32 {
    let ix = floor_i32(x);
    let iy = floor_i32(y);
    let iz = floor_i32(z);

    let fx = x - ix as f32;
    let fy = y - iy as f32;
    let fz = z - iz as f32;

    let u = fade(fx);
    let v = fade(fy);
    let w = fade(fz);

    let c000 = hash3(ix, iy, iz);
    let c100 = hash3(ix + 1, iy, iz);
    let c010 = hash3(ix, iy + 1, iz);
    let c110 = hash3(ix + 1, iy + 1, iz);
    let c001 = hash3(ix, iy, iz + 1);
    let c101 = hash3(ix + 1, iy, iz + 1);
    let c011 = hash3(ix, iy + 1, iz + 1);
    let c111 = hash3(ix + 1, iy + 1, iz + 1);

    let x00 = lerp(c000, c100, u);
    let x10 = lerp(c010, c110, u);
    let x01 = lerp(c001, c101, u);
    let x11 = lerp(c011, c111, u);

    let y0 = lerp(x00, x10, v);
    let y1 = lerp(x01, x11, v);

    lerp(y0, y1, w) * 2.0 - 1.0
}

pub fn fbm3(x: f32, y: f32, z: f32, octaves: usize) -> f32 {
    let mut value = 0.0;
    let mut amp = 0.5;
    let mut freq = 1.0;
    let mut norm = 0.0;
    for _ in 0..octaves {
        value += amp * noise3(x * freq, y * freq, z * freq);
        norm += amp;
        amp *= 0.5;
        freq *= 2.05;
    }
    value / norm
}

pub fn warped_relief(nx: f32, ny: f32, nz: f32) -> f32 {
    let wx = fbm3(nx * 2.2 + 3.1, ny * 2.2 - 1.4, nz * 2.2 + 0.7, 3);
    let wy = fbm3(nx * 2.2 - 2.3, ny * 2.2 + 4.8, nz * 2.2 - 1.1, 3);
    let wz = fbm3(nx * 2.2 + 1.5, ny * 2.2 + 0.9, nz * 2.2 + 5.2, 3);

    let px = nx * 2.9 + wx * 1.15;
    let py = ny * 2.9 + wy * 1.15;
    let pz = nz * 2.9 + wz * 1.15;

    let mut sum = 0.0;
    let mut amp = 0.55;
    let mut freq = 1.0;
    let mut norm = 0.0;
    for _ in 0..4 {
        let n = 1.0 - noise3(px * freq, py * freq, pz * freq).abs();
        sum += amp * (n * n);
        norm += amp;
        amp *= 0.5;
        freq *= 2.15;
    }
    (sum / norm).clamp(0.0, 1.0)
}
