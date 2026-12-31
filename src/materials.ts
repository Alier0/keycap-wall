import * as THREE from "three";
import { KeyDef, PITCH } from "./layout";

// Seamless 512x512 procedural matte PBT micro-grain normal & roughness maps
export function createPBTGrainTextures(maxAniso: number): {
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
} {
  const size = 256;
  const h = new Float32Array(size * size);

  // Fast deterministic periodic hash for seamless tiling
  const hash = (x: number, y: number, seed: number) => {
    const px = ((x % size) + size) % size;
    const py = ((y % size) + size) % size;
    let n = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };

  // Multi-frequency frosted PBT texture
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fine = hash(x, y, 1);
      const med =
        0.25 *
        (hash(x >> 1, y >> 1, 2) +
          hash((x >> 1) + 1, y >> 1, 2) +
          hash(x >> 1, (y >> 1) + 1, 2) +
          hash((x >> 1) + 1, (y >> 1) + 1, 2));
      h[y * size + x] = fine * 0.62 + med * 0.38;
    }
  }

  const normData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const strength = 1.65;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (h[y * size + xp] - h[y * size + xm]) * strength;
      const dy = (h[yp * size + x] - h[ym * size + x]) * strength;
      const invLen = 1 / Math.hypot(dx, dy, 1);
      const idx = (y * size + x) * 4;
      normData[idx + 0] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;

      const rv = Math.round((0.86 + h[y * size + x] * 0.28) * 255);
      const rc = Math.min(255, Math.max(0, rv));
      roughData[idx + 0] = rc;
      roughData[idx + 1] = rc;
      roughData[idx + 2] = rc;
      roughData[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(5.5, 5.5);
  normalMap.anisotropy = maxAniso;
  normalMap.generateMipmaps = true;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(5.5, 5.5);
  roughnessMap.anisotropy = maxAniso;
  roughnessMap.generateMipmaps = true;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.needsUpdate = true;

  return { normalMap, roughnessMap };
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

// Soft ambient-occlusion contact shadows baked for the repeating studio backplate
export function createContactShadowMap(
  keys: KeyDef[],
  tileW: number,
  tileH: number,
  pad: number,
  maxAniso: number
): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);

  const sx = w / tileW;
  const sz = h / tileH;

  const passes: [number, number, number][] = [
    [18, 0.36, 0.16],
    [8, 0.56, 0.04],
    [2, 0.86, -0.02],
  ];

  for (const [blur, alpha, grow] of passes) {
    ctx.save();
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.shadowColor = `rgba(0,0,0,${alpha})`;
    ctx.shadowBlur = blur;
    for (const k of keys) {
      const kw = (k.w * PITCH - 0.06 + grow) * sx;
      const kd = (k.d * PITCH - 0.06 + grow) * sz;
      const kx = (k.x * PITCH + pad) * sx - kw * 0.5;
      const kz = (k.z * PITCH + pad) * sz - kd * 0.5;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const rx = kx + ox * w;
          const rz = kz + oz * h;
          if (rx + kw < -24 || rx > w + 24 || rz + kd < -24 || rz > h + 24) continue;
          ctx.fillRect(rx, rz, kw, kd);
        }
      }
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.flipY = true;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// Custom MeshPhysicalMaterial with per-instance BoW/WoB PBT color,
// double-shot top-dish legend projection, and subtle skirt ambient occlusion.
export function createKeycapMaterial(
  legendAtlas: THREE.Texture,
  normalMap: THREE.Texture,
  roughnessMap: THREE.Texture
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.43,
    metalness: 0.0,
    ior: 1.49,
    specularIntensity: 0.9,
    clearcoat: 0.05,
    clearcoatRoughness: 0.42,
    normalMap,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughnessMap,
    envMapIntensity: 1.15,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLegendAtlas = { value: legendAtlas };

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
varying vec4 vKeyStyle;
varying vec2 vKeySize;
varying vec3 vLocalPos;
varying vec3 vLocalNorm;`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float isDark = vKeyStyle.x;
float toneVar = (vKeyStyle.w - 0.5) * 0.012;
vec3 whitePBT = vec3(0.77, 0.755, 0.725) + toneVar;
vec3 blackPBT = vec3(0.019, 0.0205, 0.024) + toneVar * 0.15;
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

vec3 legendCol = mix(vec3(0.015, 0.016, 0.019), vec3(0.80, 0.79, 0.76), isDark);
float skirtAO = mix(0.34, 1.0, smoothstep(0.0, 0.50, vLocalPos.y));
diffuseColor.rgb = mix(basePBT, legendCol, legendMask * 0.94) * skirtAO;`
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor * mix(1.0, 0.88, vKeyStyle.x), 0.24, 0.72);`
      );
  };

  return mat;
}
