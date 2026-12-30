use crate::noise::{fbm3, warped_relief, Rng};
use core::f32::consts::PI;

pub const TOTAL_AGENTS: usize = 21_000;

#[derive(Clone, Copy)]
pub struct OrbitBasis {
    pub n: [f32; 3],
    pub u: [f32; 3],
    pub v: [f32; 3],
}

#[derive(Clone, Copy)]
pub struct RingSpec {
    pub radius: f32,
    pub basis: OrbitBasis,
    pub strands: i32,
    pub spread: f32,
    pub speed: f32,
    pub share: f32,
}

pub struct FormationData {
    pub pos: Vec<f32>,
    pub size: Vec<f32>,
    pub ao: Vec<f32>,
    pub group: Vec<u8>,
    pub orbit_speed: Vec<f32>,
}

impl FormationData {
    fn new() -> Self {
        Self {
            pos: vec![0.0; TOTAL_AGENTS * 3],
            size: vec![0.0; TOTAL_AGENTS],
            ao: vec![0.0; TOTAL_AGENTS],
            group: vec![0; TOTAL_AGENTS],
            orbit_speed: vec![0.0; TOTAL_AGENTS],
        }
    }
}

pub fn make_orbit_basis(nx: f32, ny: f32, nz: f32) -> OrbitBasis {
    let len = (nx * nx + ny * ny + nz * nz).sqrt().max(1e-6);
    let ax = nx / len;
    let ay = ny / len;
    let az = nz / len;

    let (hx, hy, hz) = if ay.abs() < 0.9 {
        (0.0_f32, 1.0_f32, 0.0_f32)
    } else {
        (1.0_f32, 0.0_f32, 0.0_f32)
    };

    let mut ux = hy * az - hz * ay;
    let mut uy = hz * ax - hx * az;
    let mut uz = hx * ay - hy * ax;
    let u_len = (ux * ux + uy * uy + uz * uz).sqrt().max(1e-6);
    ux /= u_len;
    uy /= u_len;
    uz /= u_len;

    let vx = ay * uz - az * uy;
    let vy = az * ux - ax * uz;
    let vz = ax * uy - ay * ux;

    OrbitBasis {
        n: [ax, ay, az],
        u: [ux, uy, uz],
        v: [vx, vy, vz],
    }
}

/// 4 closed sweeping orbital rings arching over the upper-front planet hemisphere
pub fn build_ring_specs() -> [RingSpec; 4] {
    [
        RingSpec {
            radius: 1.30,
            basis: make_orbit_basis(0.32, 0.80, 0.50),
            strands: 3,
            spread: 0.011,
            speed: 0.14,
            share: 0.28,
        },
        RingSpec {
            radius: 1.40,
            basis: make_orbit_basis(-0.44, 0.72, 0.53),
            strands: 3,
            spread: 0.010,
            speed: -0.11,
            share: 0.27,
        },
        RingSpec {
            radius: 1.24,
            basis: make_orbit_basis(0.62, 0.58, -0.52),
            strands: 2,
            spread: 0.009,
            speed: 0.17,
            share: 0.23,
        },
        RingSpec {
            radius: 1.35,
            basis: make_orbit_basis(-0.16, 0.90, -0.40),
            strands: 2,
            spread: 0.009,
            speed: -0.13,
            share: 0.22,
        },
    ]
}

pub fn eval_ring_point(
    spec: &RingSpec,
    angle: f32,
    radial_offset: f32,
    normal_offset: f32,
) -> [f32; 3] {
    let r = spec.radius + radial_offset;
    let c = angle.cos();
    let s = angle.sin();
    let u = spec.basis.u;
    let v = spec.basis.v;
    let n = spec.basis.n;
    [
        (u[0] * c + v[0] * s) * r + n[0] * normal_offset,
        (u[1] * c + v[1] * s) * r + n[1] * normal_offset,
        (u[2] * c + v[2] * s) * r + n[2] * normal_offset,
    ]
}

/// Evaluate a closed Keplerian ellipse loop (zero open endpoints)
fn eval_ellipse_point(
    spec: &RingSpec,
    angle: f32,
    ecc: f32,
    radial_offset: f32,
    normal_offset: f32,
) -> [f32; 3] {
    let a = spec.radius + radial_offset;
    let r = a * (1.0 - ecc * ecc) / (1.0 + ecc * angle.cos());
    let c = angle.cos();
    let s = angle.sin();
    let u = spec.basis.u;
    let v = spec.basis.v;
    let n = spec.basis.n;
    [
        (u[0] * c + v[0] * s) * r + n[0] * normal_offset,
        (u[1] * c + v[1] * s) * r + n[1] * normal_offset,
        (u[2] * c + v[2] * s) * r + n[2] * normal_offset,
    ]
}

fn rand_unit_sphere(rng: &mut Rng) -> [f32; 3] {
    let z = rng.next_f32() * 2.0 - 1.0;
    let phi = rng.next_f32() * PI * 2.0;
    let r = (1.0 - z * z).max(0.0).sqrt();
    [r * phi.cos(), z, r * phi.sin()]
}

fn compute_groove_shadow(nx: f32, ny: f32, nz: f32, rings: &[RingSpec; 4]) -> f32 {
    let mut groove = 1.0_f32;
    for ring in rings.iter().take(3) {
        let n = ring.basis.n;
        let d = (nx * n[0] + ny * n[1] + nz * n[2]).abs();
        if d < 0.022 {
            let t = d / 0.022;
            groove = groove.min(0.45 + 0.55 * t * t);
        }
    }
    groove
}

/// Evaluate a ring point with subtle organic entropy (density clumps & radial/normal wobble)
fn eval_ring_organic(
    spec: &RingSpec,
    angle: f32,
    radial_offset: f32,
    normal_offset: f32,
    eccentricity: f32,
) -> [f32; 3] {
    let base = if eccentricity > 0.001 {
        eval_ellipse_point(spec, angle, eccentricity, radial_offset, normal_offset)
    } else {
        eval_ring_point(spec, angle, radial_offset, normal_offset)
    };
    // Subtle multi-octave FBM wobble along the track for natural thickness & wave entropy
    let w = fbm3(base[0] * 2.4, base[1] * 2.4, base[2] * 2.4, 2);
    [
        base[0] + spec.basis.n[0] * w * 0.016 + base[0] * w * 0.012,
        base[1] + spec.basis.n[1] * w * 0.016 + base[1] * w * 0.012,
        base[2] + spec.basis.n[2] * w * 0.016 + base[2] * w * 0.012,
    ]
}

/// Populate a crisp planet orb of radius `planet_r` with organic entropy
/// (no regular Fibonacci grid lines), high density in the middle, and a clear circular edge.
fn fill_crisp_planet(
    rng: &mut Rng,
    rings: &[RingSpec; 4],
    planet_r: f32,
    core_count: usize,
    shell_count: usize,
    f: &mut FormationData,
) -> usize {
    // 1. Center-dense volumetric interior strictly within 0.94 * planet_r with independent internal circulation
    for i in 0..core_count {
        let dir = rand_unit_sphere(rng);
        let rad = (0.02 + rng.next_f32().powf(1.75) * 0.90) * planet_r;
        let relief = warped_relief(dir[0] * 1.25, dir[1] * 1.25, dir[2] * 1.25);
        let swirl = fbm3(dir[0] * 3.1, dir[1] * 3.1, dir[2] * 3.1, 2);
        let r_final = (rad * (0.93 + swirl * 0.09)).clamp(0.01, 0.94 * planet_r);

        let i3 = i * 3;
        f.pos[i3] = dir[0] * r_final;
        f.pos[i3 + 1] = dir[1] * r_final;
        f.pos[i3 + 2] = dir[2] * r_final;

        let center_w = 1.0 - (rad / (0.92 * planet_r)).clamp(0.0, 1.0);
        f.size[i] = 0.85 + center_w * 0.90 + relief * 0.85 + rng.next_f32() * 0.65;
        f.ao[i] = ((0.50 + 0.50 * relief) * (0.82 + rng.next_f32() * 0.25)).min(1.0);
        f.group[i] = 0;
        // Organic internal circulation across crossing axes
        let dir_sign = if rng.next_f32() > 0.5 { 1.0 } else { -1.0 };
        f.orbit_speed[i] = dir_sign * (0.02 + rng.next_f32() * 0.06);
    }

    // 2. Stochastic organic spherical outer shell at planet_r (pure random sphere sampling -> zero lattice patterns)
    let mut cursor = core_count;
    for _ in 0..shell_count {
        let idx = cursor;
        cursor += 1;

        let mut dir = rand_unit_sphere(rng);
        // Subtle natural clumping via warped_relief rejection-perturbation
        for _ in 0..2 {
            let cand = rand_unit_sphere(rng);
            let r_val = warped_relief(cand[0], cand[1], cand[2]);
            if r_val > 0.34 || rng.next_f32() < 0.45 {
                dir = cand;
                break;
            }
        }
        let (nx, ny, nz) = (dir[0], dir[1], dir[2]);

        let relief = warped_relief(nx, ny, nz);
        let micro = fbm3(nx * 5.2, ny * 5.2, nz * 5.2, 2);
        let groove = compute_groove_shadow(nx, ny, nz, rings);
        let rad = planet_r * (0.988 + (relief - 0.45) * 0.036 + micro * 0.014 - (1.0 - groove) * 0.012);

        let i3 = idx * 3;
        f.pos[i3] = nx * rad;
        f.pos[i3 + 1] = ny * rad;
        f.pos[i3 + 2] = nz * rad;

        let sz_roll = rng.next_f32();
        f.size[idx] = if sz_roll > 0.72 && relief > 0.42 {
            1.45 + relief * 1.05 + rng.next_f32() * 0.55
        } else if sz_roll < 0.25 {
            0.55 + rng.next_f32() * 0.45
        } else {
            0.85 + relief * 0.75 + rng.next_f32() * 0.45
        };
        f.ao[idx] = ((0.40 + 0.60 * relief.powf(0.85)) * groove * (0.85 + rng.next_f32() * 0.24)).min(1.0);
        f.group[idx] = 0;
        // Subtle slow multi-axis surface wander while staying on the sphere silhouette
        let dir_sign = if rng.next_f32() > 0.5 { 1.0 } else { -1.0 };
        f.orbit_speed[idx] = dir_sign * (0.008 + rng.next_f32() * 0.022);
    }

    cursor
}

/// Add sparse natural free dots near the planet and orbits (mostly fine, some mid, rare full-size)
fn fill_ambient_dust(
    rng: &mut Rng,
    rings: &[RingSpec; 4],
    planet_r: f32,
    start: usize,
    total: usize,
    eccentricity: f32,
    f: &mut FormationData,
) {
    let dust_count = total - start;
    let planet_dust = dust_count / 2;

    for i in 0..dust_count {
        let idx = start + i;
        let i3 = idx * 3;

        // Heavy-tailed size distribution: ~78% fine, ~17% mid, ~5% rare regular/large
        let roll = rng.next_f32();
        let dot_size = if roll > 0.95 {
            1.35 + rng.next_f32() * 0.45
        } else if roll > 0.78 {
            0.88 + rng.next_f32() * 0.36
        } else {
            0.45 + rng.next_f32() * 0.36
        };

        if i < planet_dust {
            let dir = rand_unit_sphere(rng);
            let rad = planet_r + 0.05 + rng.next_f32().powf(1.35) * 0.24;
            f.pos[i3] = dir[0] * rad;
            f.pos[i3 + 1] = dir[1] * rad;
            f.pos[i3 + 2] = dir[2] * rad;

            f.size[idx] = dot_size;
            f.ao[idx] = 0.56 + rng.next_f32() * 0.38;
            f.group[idx] = ((i % rings.len()) + 1) as u8;
            f.orbit_speed[idx] = 0.03 + rng.next_f32() * 0.06;
        } else {
            let r_idx = i % rings.len();
            let spec = &rings[r_idx];
            let angle = rng.next_f32() * PI * 2.0;
            let radial_off = (rng.next_f32() - 0.5) * 0.18;
            let normal_off = (rng.next_f32() - 0.5) * 0.13;
            let p = if eccentricity > 0.001 {
                eval_ellipse_point(spec, angle, eccentricity, radial_off, normal_off)
            } else {
                eval_ring_point(spec, angle, radial_off, normal_off)
            };

            f.pos[i3] = p[0];
            f.pos[i3 + 1] = p[1];
            f.pos[i3 + 2] = p[2];

            f.size[idx] = dot_size;
            f.ao[idx] = 0.62 + rng.next_f32() * 0.36;
            f.group[idx] = (r_idx + 1) as u8;
            f.orbit_speed[idx] = spec.speed * (0.60 + rng.next_f32() * 0.60);
        }
    }
}

/// Formation 0: Crisp Planet (`r = 0.98`) + clear dark gap + 4 organic orbital rings + sparse varied free dots.
pub fn build_orb(rings: &[RingSpec; 4]) -> FormationData {
    let mut rng = Rng::new(4207);
    let mut f = FormationData::new();

    let core_count = 5_200_usize;
    let shell_count = 9_600_usize;
    let dust_reserve = 480_usize;

    let mut cursor = fill_crisp_planet(&mut rng, rings, 0.98, core_count, shell_count, &mut f);

    let ring_count = TOTAL_AGENTS - cursor - dust_reserve;
    let ring_start = cursor;
    for (r_idx, spec) in rings.iter().enumerate() {
        let count = if r_idx == rings.len() - 1 {
            ring_start + ring_count - cursor
        } else {
            (ring_count as f32 * spec.share + 0.5) as usize
        };

        for _ in 0..count {
            let idx = cursor;
            cursor += 1;
            let angle = rng.next_f32() * PI * 2.0;
            let strand = (rng.next_f32() * spec.strands as f32) as i32;
            let strand_off = strand as f32 - (spec.strands - 1) as f32 * 0.5;
            let radial_offset = strand_off * spec.spread + (rng.next_f32() - 0.5) * 0.015;
            let normal_offset = (rng.next_f32() - 0.5) * 0.016;

            let p = eval_ring_organic(spec, angle, radial_offset, normal_offset, 0.0);
            let i3 = idx * 3;
            f.pos[i3] = p[0];
            f.pos[i3 + 1] = p[1];
            f.pos[i3 + 2] = p[2];

            f.size[idx] = 0.62 + rng.next_f32().powf(1.2) * 1.35;
            f.ao[idx] = 0.78 + rng.next_f32() * 0.22;
            f.group[idx] = (r_idx + 1) as u8;
            f.orbit_speed[idx] = spec.speed * (0.70 + rng.next_f32() * 0.60);
        }
    }

    fill_ambient_dust(&mut rng, rings, 0.98, cursor, TOTAL_AGENTS, 0.0, &mut f);
    f
}

/// Formation 1: Constellation — crisp planet (`r = 0.64`) + organic Saturn rings + outer loops + sparse free dots.
pub fn build_constellation(rings: &[RingSpec; 4], disc_basis: &OrbitBasis) -> FormationData {
    let mut rng = Rng::new(9103);
    let mut f = FormationData::new();

    let core_count = 3_600_usize;
    let shell_count = 5_300_usize;
    let disc_count = 8_100_usize;
    let dust_reserve = 480_usize;

    let mut cursor = fill_crisp_planet(&mut rng, rings, 0.64, core_count, shell_count, &mut f);

    for _ in 0..disc_count {
        let idx = cursor;
        cursor += 1;
        let angle = rng.next_f32() * PI * 2.0;
        let band = rng.next_f32();
        let r_base = if band < 0.45 {
            0.88 + (band / 0.45) * 0.23
        } else {
            1.16 + ((band - 0.45) / 0.55) * 0.34
        };
        let wobble = fbm3(angle.cos() * 2.2, angle.sin() * 2.2, band * 3.0, 2);
        let r = r_base + wobble * 0.032 + (rng.next_f32() - 0.5) * 0.018;
        let h = (rng.next_f32() - 0.5) * 0.032 + wobble * 0.015;

        let c = angle.cos();
        let s = angle.sin();
        let i3 = idx * 3;
        f.pos[i3] = (disc_basis.u[0] * c + disc_basis.v[0] * s) * r + disc_basis.n[0] * h;
        f.pos[i3 + 1] = (disc_basis.u[1] * c + disc_basis.v[1] * s) * r + disc_basis.n[1] * h;
        f.pos[i3 + 2] = (disc_basis.u[2] * c + disc_basis.v[2] * s) * r + disc_basis.n[2] * h;

        f.size[idx] = 0.62 + rng.next_f32().powf(1.1) * 1.18;
        f.ao[idx] = 0.68 + rng.next_f32() * 0.32;
        f.group[idx] = 5;
        f.orbit_speed[idx] = (0.28 / r.powf(0.8)) * (0.75 + rng.next_f32() * 0.50);
    }

    let remain = TOTAL_AGENTS - cursor - dust_reserve;
    for k in 0..remain {
        let idx = cursor;
        cursor += 1;
        let r_idx = k % rings.len();
        let spec = &rings[r_idx];
        let angle = rng.next_f32() * PI * 2.0;
        let radial_offset = 0.14 + (rng.next_f32() - 0.5) * 0.022;
        let normal_offset = (rng.next_f32() - 0.5) * 0.016;
        let p = eval_ring_organic(spec, angle, radial_offset, normal_offset, 0.0);

        let i3 = idx * 3;
        f.pos[i3] = p[0];
        f.pos[i3 + 1] = p[1];
        f.pos[i3 + 2] = p[2];

        f.size[idx] = 0.65 + rng.next_f32() * 1.25;
        f.ao[idx] = 0.78 + rng.next_f32() * 0.22;
        f.group[idx] = (r_idx + 1) as u8;
        f.orbit_speed[idx] = spec.speed * (0.85 + rng.next_f32() * 0.60);
    }

    fill_ambient_dust(&mut rng, rings, 0.64, cursor, TOTAL_AGENTS, 0.0, &mut f);
    f
}

/// Formation 2: Keplerian Corona — crisp planet (`r = 0.78`) + 4 organic elliptical orbits + sparse free dots.
pub fn build_kepler_corona(rings: &[RingSpec; 4]) -> FormationData {
    let mut rng = Rng::new(6143);
    let mut f = FormationData::new();

    let core_count = 4_200_usize;
    let shell_count = 7_500_usize;
    let dust_reserve = 480_usize;
    let ecc = 0.24_f32;

    let mut cursor = fill_crisp_planet(&mut rng, rings, 0.78, core_count, shell_count, &mut f);

    let remain = TOTAL_AGENTS - cursor - dust_reserve;
    for k in 0..remain {
        let idx = cursor;
        cursor += 1;
        let r_idx = k % rings.len();
        let spec = &rings[r_idx];
        let angle = rng.next_f32() * PI * 2.0;
        let strand = ((k / rings.len()) % 3) as f32 - 1.0;
        let radial_offset = 0.08 + strand * 0.013 + (rng.next_f32() - 0.5) * 0.015;
        let normal_offset = (rng.next_f32() - 0.5) * 0.016;

        let p = eval_ring_organic(spec, angle, radial_offset, normal_offset, ecc);
        let i3 = idx * 3;
        f.pos[i3] = p[0];
        f.pos[i3 + 1] = p[1];
        f.pos[i3 + 2] = p[2];

        f.size[idx] = 0.65 + rng.next_f32().powf(1.15) * 1.30;
        f.ao[idx] = 0.78 + rng.next_f32() * 0.22;
        f.group[idx] = (r_idx + 1) as u8;
        f.orbit_speed[idx] = spec.speed * (0.85 + rng.next_f32() * 0.55);
    }

    fill_ambient_dust(&mut rng, rings, 0.78, cursor, TOTAL_AGENTS, ecc, &mut f);
    f
}

/// Formation 3: Harmonic Gyro — crisp planet (`r = 0.88`) + 3 organic gimbal rings + sparse free dots.
pub fn build_harmonic_gyro(rings: &[RingSpec; 4]) -> FormationData {
    let mut rng = Rng::new(8821);
    let mut f = FormationData::new();

    let core_count = 4_600_usize;
    let shell_count = 8_200_usize;
    let dust_reserve = 480_usize;

    let mut cursor = fill_crisp_planet(&mut rng, rings, 0.88, core_count, shell_count, &mut f);

    let remain = TOTAL_AGENTS - cursor - dust_reserve;
    for k in 0..remain {
        let idx = cursor;
        cursor += 1;
        let r_idx = k % 3;
        let spec = &rings[r_idx];
        let angle = rng.next_f32() * PI * 2.0;
        let ribbon = ((k / 3) % 4) as f32 - 1.5;
        let radial_offset = ribbon * 0.014 + (rng.next_f32() - 0.5) * 0.015;
        let normal_offset = (rng.next_f32() - 0.5) * 0.018;
        let p = eval_ring_organic(spec, angle, radial_offset, normal_offset, 0.0);

        let i3 = idx * 3;
        f.pos[i3] = p[0];
        f.pos[i3 + 1] = p[1];
        f.pos[i3 + 2] = p[2];

        f.size[idx] = 0.65 + rng.next_f32().powf(1.15) * 1.38;
        f.ao[idx] = 0.80 + rng.next_f32() * 0.20;
        f.group[idx] = (r_idx + 1) as u8;
        f.orbit_speed[idx] = spec.speed * (1.0 + rng.next_f32() * 0.65);
    }

    fill_ambient_dust(&mut rng, rings, 0.88, cursor, TOTAL_AGENTS, 0.0, &mut f);
    f
}
