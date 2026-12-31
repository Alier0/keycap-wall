import * as THREE from "three";
import { KeyDef, PITCH } from "./layout";

// Seamless sandy PBT grain: fine, dense micro-speckle stored as height in R,
// packed with a roughness variation in G. Sampled triplanar in the keycap shader
// so tops and side walls get the same grain density.
export function createPBTGrainTexture(maxAniso: number): THREE.DataTexture {
  const size = 512;
  const hash = (x: number, y: number, seed: number) => {
    const px = ((x % size) + size) % size;
    const py = ((y % size) + size) % size;
    let n = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };

  // Value noise on a periodic lattice (cell = lattice spacing in texels)
  const vnoise = (x: number, y: number, cell: number, seed: number) => {
    const period = size / cell;
    const gx = x / cell;
    const gy = y / cell;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    let fx = gx - x0;
    let fy = gy - y0;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const wrap = (v: number) => ((v % period) + period) % period;
    const h00 = hash(wrap(x0), wrap(y0), seed);
    const h10 = hash(wrap(x0 + 1), wrap(y0), seed);
    const h01 = hash(wrap(x0), wrap(y0 + 1), seed);
    const h11 = hash(wrap(x0 + 1), wrap(y0 + 1), seed);
    return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
  };

  const h = new Float32Array(size * size);
  let lo = Infinity;
  let hi = -Infinity;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sandy speckle: crisp pixel grain + ~2-3 texel grains + soft large mottling
      const crisp = hash(x, y, 1);
      const grain = vnoise(x, y, 2, 2);
      const grain2 = vnoise(x, y, 4, 3);
      const soft = vnoise(x, y, 16, 4);
      const v = crisp * 0.34 + grain * 0.36 + grain2 * 0.18 + soft * 0.12;
      h[y * size + x] = v;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }

  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = (h[i] - lo) / Math.max(hi - lo, 1e-6);
    // Slight contrast boost so speckles read clearly
    const c = Math.min(1, Math.max(0, (v - 0.5) * 1.35 + 0.5));
    data[i * 4 + 0] = Math.round(c * 255);
    data[i * 4 + 1] = Math.round((0.5 + (c - 0.5) * 0.8) * 255);
    data[i * 4 + 2] = 0;
    data[i * 4 + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAniso;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// 2048x1024 Double-Shot Legend Atlas (16x8 grid, 128x128 per key)
export function createLegendAtlas(keys: KeyDef[], maxAniso: number): THREE.CanvasTexture {
  const cols = 16;
  const rows = 8;
  const cell = 128;
  const c = document.createElement("canvas");
  c.width = cols * cell;
  c.height = rows * cell;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, c.width, c.height);

  const fontStack = '"Inter", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!k.top && !k.sub) continue;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = col * cell;
    const oy = row * cell;

    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, cell, cell);
    ctx.clip();

    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";

    const aspectX = Math.min(1, k.d / k.w);
    const aspectY = Math.min(1, k.w / k.d);

    ctx.translate(ox + cell * 0.5, oy + cell * 0.5);
    ctx.scale(aspectX, aspectY);

    if (k.align === "c") {
      ctx.textAlign = "center";
      const len = k.top.length;
      const fs = len === 1 ? 44 : len <= 3 ? 28 : len <= 5 ? 24 : 21;
      ctx.font = `600 ${fs}px ${fontStack}`;
      ctx.fillText(k.top, 0, 1);
    } else {
      const padX = (-cell * 0.34) / aspectX;
      ctx.textAlign = "left";
      if (k.sub) {
        ctx.font = `600 28px ${fontStack}`;
        ctx.fillText(k.top, padX, -20);
        const subFs = k.sub.length > 2 ? 17 : 26;
        ctx.font = `500 ${subFs}px ${fontStack}`;
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.fillText(k.sub, padX, 22);
      } else {
        ctx.font = `600 38px ${fontStack}`;
        ctx.fillText(k.top, padX, -14);
      }
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.flipY = false;
  tex.anisotropy = maxAniso;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// Custom MeshPhysicalMaterial with per-instance black/white PBT color,
// triplanar sandy grain (normal bump + roughness + speckle albedo),
// double-shot top-dish legend projection, and skirt ambient occlusion.
export function createKeycapMaterial(
  legendAtlas: THREE.Texture,
  grainTex: THREE.Texture
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.56,
    metalness: 0.0,
    ior: 1.49,
    specularIntensity: 0.85,
    clearcoat: 0.0,
    envMapIntensity: 0.55,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLegendAtlas = { value: legendAtlas };
    shader.uniforms.uGrain = { value: grainTex };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec4 aKeyStyle;
attribute vec2 aKeySize;
varying vec4 vKeyStyle;
varying vec2 vKeySize;
varying vec3 vLocalPos;
varying vec3 vLocalNorm;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vKeyStyle = aKeyStyle;
vKeySize = aKeySize;
vLocalPos = position;
vLocalNorm = normalize(normal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform sampler2D uLegendAtlas;
uniform sampler2D uGrain;
varying vec4 vKeyStyle;
varying vec2 vKeySize;
varying vec3 vLocalPos;
varying vec3 vLocalNorm;
float gGrainH = 0.5;
float gGrainR = 0.5;
float gGrainFade = 1.0;

vec2 grainSample(vec2 uv) {
  return texture2D(uGrain, uv).rg;
}

// Triplanar sample of the grain height (R) and roughness variation (G)
void computeGrain() {
  // One texture tile (512 texels) spans ~1.05 world units -> ~2.5 texels per speckle,
  // roughly 35-45 speckles across a 1u key, like the reference.
  const float grainScale = 1.35;
  vec3 bw = pow(abs(vLocalNorm), vec3(5.0));
  bw /= max(bw.x + bw.y + bw.z, 1e-4);
  vec2 sx = grainSample(vLocalPos.zy * grainScale + vec2(vKeyStyle.w * 7.3, vKeyStyle.w * 3.1));
  vec2 sy = grainSample(vLocalPos.xz * grainScale + vec2(vKeyStyle.w * 5.7, vKeyStyle.w * 9.2));
  vec2 sz = grainSample(vLocalPos.xy * grainScale + vec2(vKeyStyle.w * 2.9, vKeyStyle.w * 6.4));
  vec2 g = sx * bw.x + sy * bw.y + sz * bw.z;
  gGrainH = g.r;
  gGrainR = g.g;
  // Fade the bump when a speckle gets smaller than a pixel (prevents shimmer when zoomed out)
  float fw = fwidth(gGrainH);
  gGrainFade = 1.0 - smoothstep(0.18, 0.55, fw);
}

// Bump mapping from a height field using screen-space derivatives (Mikkelsen)
vec3 perturbByHeight(vec3 surfPos, vec3 surfNorm, float h, float strength) {
  vec3 sigmaX = dFdx(surfPos);
  vec3 sigmaY = dFdy(surfPos);
  vec3 r1 = cross(sigmaY, surfNorm);
  vec3 r2 = cross(surfNorm, sigmaX);
  float det = dot(sigmaX, r1);
  float dhdx = dFdx(h);
  float dhdy = dFdy(h);
  vec3 grad = sign(det) * (dhdx * r1 + dhdy * r2);
  return normalize(abs(det) * surfNorm - grad * strength);
}`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
computeGrain();
float isDark = vKeyStyle.x;
float toneVar = (vKeyStyle.w - 0.5) * 0.014;
vec3 whitePBT = vec3(0.84, 0.815, 0.765) + toneVar;
vec3 blackPBT = vec3(0.0125, 0.0125, 0.0135) + toneVar * 0.1;
vec3 basePBT = mix(whitePBT, blackPBT, isDark);

float topW = max(vKeySize.x - 0.44, 0.6);
float topD = max(vKeySize.y - 0.52, 0.6);
vec2 topUV = vec2(vLocalPos.x / topW + 0.5, (vLocalPos.z + 0.02) / topD + 0.5);
float inTop =
  smoothstep(0.02, 0.08, topUV.x) * smoothstep(0.98, 0.92, topUV.x) *
  smoothstep(0.02, 0.08, topUV.y) * smoothstep(0.98, 0.92, topUV.y) *
  smoothstep(0.72, 0.86, vLocalNorm.y);

float legendMask = 0.0;
if (inTop > 0.001) {
  vec2 atlasUV = (vec2(vKeyStyle.y, vKeyStyle.z) + clamp(topUV, 0.01, 0.99)) / vec2(16.0, 8.0);
  legendMask = texture2D(uLegendAtlas, atlasUV).a * inTop;
}

vec3 legendCol = mix(vec3(0.018, 0.018, 0.020), vec3(0.80, 0.79, 0.76), isDark);
// Speckle tint: grain visible in the albedo too, stronger on charcoal keys
float speck = (gGrainH - 0.5) * mix(0.20, 0.55, isDark) * mix(0.45, 1.0, gGrainFade);
// Skirt AO: gaps between keys fall into deep shadow
float skirtAO = mix(0.16, 1.0, smoothstep(0.0, 0.46, vLocalPos.y));
diffuseColor.rgb = mix(basePBT, legendCol, legendMask * 0.94) * (1.0 + speck) * skirtAO;`
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = roughness;
roughnessFactor = clamp(roughnessFactor + (gGrainR - 0.5) * 0.22 * gGrainFade, 0.3, 0.9);
// Rounded edges / bevels catch a slightly softer sheen
float bevel = 1.0 - smoothstep(0.55, 0.92, abs(vLocalNorm.y));
roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.82, bevel * step(0.25, vLocalPos.y));`
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
normal = perturbByHeight(-vViewPosition, normal, gGrainH, 0.030 * gGrainFade);`
      );
  };

  return mat;
}
