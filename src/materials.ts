import * as THREE from "three";
import { KeyDef } from "./layout";

// Seamless, faint satin grain: smooth fine noise stored as height in R,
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
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Only smooth, low-contrast noise; no per-texel white noise
      h[y * size + x] = vnoise(x, y, 2, 2) * 0.65 + vnoise(x, y, 4, 3) * 0.35;
    }
  }

  // Separable, tileable blur softens the remaining grain
  const tmp = new Float32Array(size * size);
  const blurred = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = (x + size - 1) % size;
      const r = (x + 1) % size;
      tmp[y * size + x] = h[y * size + l] * 0.25 + h[y * size + x] * 0.5 + h[y * size + r] * 0.25;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (y + size - 1) % size;
      const d = (y + 1) % size;
      blurred[y * size + x] = tmp[u * size + x] * 0.25 + tmp[y * size + x] * 0.5 + tmp[d * size + x] * 0.25;
    }
  }

  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const c = blurred[i];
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

// Double-shot legend atlas, 16x8 grid. Cells are 512px when the GPU allows an
// 8192px texture, otherwise 256px, so letters stay crisp when magnified.
export function createLegendAtlas(keys: KeyDef[], maxAniso: number, maxTextureSize = 4096): THREE.CanvasTexture {
  const cols = 16;
  const rows = 8;
  const cell = maxTextureSize >= 8192 ? 512 : 256;
  const scale = cell / 128;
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

    type Line = { text: string; size: number; weight: number; y: number; alpha: number };
    let lines: Line[];
    if (k.sub) {
      lines = [
        { text: k.top, size: 30, weight: 600, y: -20, alpha: 1 },
        { text: k.sub, size: k.sub.length > 2 ? 22 : 28, weight: 500, y: 21, alpha: 0.85 },
      ];
    } else {
      const len = k.top.length;
      const size = len === 1 ? 48 : len <= 3 ? 34 : len <= 5 ? 30 : 25;
      lines = [{ text: k.top, size, weight: 600, y: 0, alpha: 1 }];
    }

    // Measure the ink itself and fit the whole legend inside the circular dish.
    // Both axes use the same scale, so the glyphs are never stretched.
    ctx.textAlign = "center";
    const measured = lines.map((line) => {
      const font = (px: number) => `${line.weight} ${px}px ${fontStack}`;
      ctx.font = font(line.size);
      const m = ctx.measureText(line.text);
      return {
        ...line,
        left: -m.actualBoundingBoxLeft,
        right: m.actualBoundingBoxRight,
        top: line.y - m.actualBoundingBoxAscent,
        bottom: line.y + m.actualBoundingBoxDescent,
      };
    });
    const left = Math.min(...measured.map((m) => m.left));
    const right = Math.max(...measured.map((m) => m.right));
    const top = Math.min(...measured.map((m) => m.top));
    const bottom = Math.max(...measured.map((m) => m.bottom));
    const cx = (left + right) * 0.5;
    const cy = (top + bottom) * 0.5;
    let radius = 0;
    for (const m of measured) {
      for (const x of [m.left, m.right]) {
        for (const y of [m.top, m.bottom]) {
          radius = Math.max(radius, Math.hypot(x - cx, y - cy));
        }
      }
    }
    const fit = radius > 52 ? 52 / radius : 1;
    ctx.translate(ox + cell * 0.5, oy + cell * 0.5);
    ctx.scale(scale * fit, scale * fit);
    ctx.translate(-cx, -cy);
    for (const line of lines) {
      ctx.font = `${line.weight} ${line.size}px ${fontStack}`;
      ctx.fillStyle = `rgba(255,255,255,${line.alpha})`;
      ctx.fillText(line.text, 0, line.y);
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
// near-smooth satin plastic with a faint, filtered fine grain,
// double-shot top-dish legend projection, and skirt ambient occlusion.
export function createKeycapMaterial(
  legendAtlas: THREE.Texture,
  grainTex: THREE.Texture
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.39,
    metalness: 0.0,
    ior: 1.49,
    specularIntensity: 0.9,
    clearcoat: 0.0,
    envMapIntensity: 0.70,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLegendAtlas = { value: legendAtlas };
    shader.uniforms.uGrain = { value: grainTex };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float _topmask;
attribute vec4 aKeyStyle;
attribute vec2 aKeySize;
varying float vTopMask;
varying vec4 vKeyStyle;
varying vec2 vKeySize;
varying vec3 vLocalPos;
varying vec3 vLocalNorm;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vTopMask = _topmask;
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
varying float vTopMask;
varying vec4 vKeyStyle;
varying vec2 vKeySize;
varying vec3 vLocalPos;
varying vec3 vLocalNorm;
float gGrainH = 0.5;
float gGrainR = 0.5;
float gGrainFade = 1.0;

vec2 grainSample(vec2 uv) {
  // Positive mip bias selects a slightly smoother mip level
  return texture2D(uGrain, uv, 0.75).rg;
}

// Triplanar sample of the grain height (R) and roughness variation (G)
void computeGrain() {
  // Fine grain: smaller and much weaker than a sandy texture
  const float grainScale = 2.2;
  vec3 bw = pow(abs(vLocalNorm), vec3(5.0));
  bw /= max(bw.x + bw.y + bw.z, 1e-4);
  vec2 sx = grainSample(vLocalPos.zy * grainScale + vec2(vKeyStyle.w * 7.3, vKeyStyle.w * 3.1));
  vec2 sy = grainSample(vLocalPos.xz * grainScale + vec2(vKeyStyle.w * 5.7, vKeyStyle.w * 9.2));
  vec2 sz = grainSample(vLocalPos.xy * grainScale + vec2(vKeyStyle.w * 2.9, vKeyStyle.w * 6.4));
  vec2 g = sx * bw.x + sy * bw.y + sz * bw.z;
  gGrainH = g.r;
  gGrainR = g.g;
  // Fade with screen-space footprint so grain disappears entirely when zoomed out
  vec3 dx = dFdx(vLocalPos);
  vec3 dy = dFdy(vLocalPos);
  float texelsPerPixel = max(length(dx), length(dy)) * grainScale * 512.0;
  gGrainFade = 1.0 - smoothstep(1.2, 4.0, texelsPerPixel);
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

// Map the legend onto the DSA spherical dish by arc length from its center.
// Azimuthal equidistant coordinates are identical along every direction.
const float dishSphereR = 1.784;
const float dishEdgeArc = 0.6279; // 1.784 * asin(0.615 / 1.784)
vec2 dishPos = vLocalPos.xz;
float dishR = length(dishPos);
float dishArc = dishSphereR * asin(clamp(dishR / dishSphereR, 0.0, 1.0));
vec2 surfacePos = dishR > 0.00001 ? dishPos * (dishArc / dishR) : dishPos;
vec2 topUV = surfacePos / (2.0 * dishEdgeArc) + 0.5;
float inTop = vTopMask * (1.0 - smoothstep(dishEdgeArc - 0.008, dishEdgeArc, dishArc));

float legendMask = 0.0;
if (inTop > 0.001) {
  vec2 atlasUV = (vec2(vKeyStyle.y, vKeyStyle.z) + clamp(topUV, 0.01, 0.99)) / vec2(16.0, 8.0);
  legendMask = texture2D(uLegendAtlas, atlasUV).a * inTop;
}

vec3 legendCol = mix(vec3(0.018, 0.018, 0.020), vec3(0.80, 0.79, 0.76), isDark);
// Barely perceptible color variation in the satin surface
float speck = 0.0;
// Long, soft gradient down the walls; gaps between keys remain dark
float skirtAO = mix(0.14, 1.0, smoothstep(0.0, 0.60, vLocalPos.y));
diffuseColor.rgb = mix(basePBT, legendCol, legendMask * 0.94) * (1.0 + speck) * skirtAO;`
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = roughness;
roughnessFactor = clamp(roughnessFactor, 0.3, 0.9);
// Rounded edges / bevels catch a slightly softer sheen
float bevel = 1.0 - smoothstep(0.55, 0.92, abs(vLocalNorm.y));
roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.78, bevel * smoothstep(0.20, 0.45, vLocalPos.y));`
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
// Grain bump removed: the satin surface stays smooth and does not shimmer.`
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>
// Soft scattering on lighter plastic and gentle highlights on rounded edges
{
  vec3 vn = normalize(vLocalNorm);
  vec3 viewDir = normalize(vViewPosition);
  float topEdge = smoothstep(0.45, 0.78, vn.y) * (1.0 - smoothstep(0.90, 0.995, vn.y));
  float upper = smoothstep(0.30, 0.72, vLocalPos.y);
  float litSide = 0.65 + 0.35 * clamp(-vn.x * 0.6 - vn.z * 0.8, -1.0, 1.0);
  float facing = clamp(dot(normal, viewDir), 0.0, 1.0);
  float fresnel = pow(1.0 - facing, 2.0);

  vec3 scatter = diffuseColor.rgb * (1.0 - isDark) * (0.025 + 0.040 * upper);
  vec3 blackFill = vec3(1.0, 0.995, 0.985) * isDark * (1.0 - legendMask) *
    (0.001 + 0.004 * upper * (1.0 - smoothstep(0.6, 1.0, vn.y)));
  vec3 edgeTint = mix(vec3(0.95, 0.93, 0.89), vec3(0.30, 0.305, 0.32), isDark);
  vec3 edgeGlow = edgeTint * (topEdge * mix(0.11, 0.30, isDark) + fresnel * upper * mix(0.02, 0.08, isDark)) * litSide;
  totalEmissiveRadiance += scatter + blackFill + edgeGlow * (1.0 - legendMask * 0.7);
}`
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <aomap_fragment>",
      `#include <aomap_fragment>
{
  // Broad, soft gradient across each key, as if lit by a large overhead softbox
  vec2 rel = vec2(vLocalPos.x / max(vKeySize.x, 0.1), vLocalPos.z / max(vKeySize.y, 0.1));
  vec3 vn2 = normalize(vLocalNorm);
  float wall = 1.0 - smoothstep(0.55, 0.95, vn2.y);
  float softLight = 1.08 - 0.20 * clamp(rel.x * 0.55 + rel.y * 0.85 + 0.5, 0.0, 1.0);
  float wallLight = mix(0.78, 1.12, clamp(0.5 - vn2.x * 0.35 - vn2.z * 0.45, 0.0, 1.0));
  float gradient = softLight * mix(1.0, wallLight, wall);
  reflectedLight.directDiffuse *= gradient;
  reflectedLight.indirectDiffuse *= gradient;
  // Keep black plastic deep while preserving soft reflections
  float darkSpec = mix(1.0, 0.48, isDark);
  reflectedLight.directSpecular *= darkSpec;
  reflectedLight.indirectSpecular *= darkSpec;
}`
    );
  };

  return mat;
}
