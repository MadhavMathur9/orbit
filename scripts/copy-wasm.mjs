import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const src = resolve("crates/orbit-sim/target/wasm32-unknown-unknown/release/orbit_sim.wasm");
const outDir = resolve("public");
const dst = resolve(outDir, "orbit_sim.wasm");

mkdirSync(outDir, { recursive: true });
copyFileSync(src, dst);
console.log(`Copied ${src} -> ${dst}`);
