import * as THREE from "three";
import { KeyDef } from "../layout";

// Double-shot legend atlas, 16x8 grid (identical legend layout & style to main 9126a8c).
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

  const fontStack = '"Montserrat", "Avenir Next", "SF Pro Rounded", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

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
        { text: k.top, size: 25, weight: 600, y: -18, alpha: 0.96 },
        { text: k.sub, size: k.sub.length > 2 ? 17 : 25, weight: 600, y: 19, alpha: 0.90 },
      ];
    } else {
      const len = k.top.length;
      const size = len === 1 ? 36 : len <= 3 ? 24 : len <= 5 ? 21 : 18;
      lines = [{ text: k.top, size, weight: 600, y: 0, alpha: 0.96 }];
    }

    ctx.textAlign = "center";
    const measured = lines.map((line) => {
      ctx.font = `${line.weight} ${line.size}px ${fontStack}`;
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
    const fit = radius > 42 ? 42 / radius : 1;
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

// Physically-based black satin PBT material driven by Cycles-baked diffuse lightmap,
// neighbor-occluded Cycles AO map, and matching Cycles studio HDRI PMREM.
// No fake emissive rim hacks or artificial wall gradients.
export function createCyclesMatchedKeycapMaterial(
  legendAtlas: THREE.Texture,
  lightMap: THREE.Texture,
  aoMap: THREE.Texture,
  lightMapScale: number
): THREE.MeshPhysicalMaterial {
  lightMap.channel = 0;
  aoMap.channel = 0;

  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.46,
    metalness: 0.0,
    ior: 1.48,
    specularIntensity: 0.48,
    clearcoat: 0.0,
    envMapIntensity: 1.0,
    lightMap,
    // Three.js divides lightMap irradiance by PI in RE_IndirectDiffuse_Physical,
    // whereas Cycles DIFFUSE bake already stores irradiance/PI (Lambertian exitance for albedo=1).
    lightMapIntensity: lightMapScale * Math.PI,
    aoMap,
    aoMapIntensity: 1.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLegendAtlas = { value: legendAtlas };

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float _topmask;
attribute vec4 aKeyStyle;
varying float vTopMask;
varying vec4 vKeyStyle;
varying vec3 vLocalPos;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vTopMask = _topmask;
vKeyStyle = aKeyStyle;
vLocalPos = position;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform sampler2D uLegendAtlas;
varying float vTopMask;
varying vec4 vKeyStyle;
varying vec3 vLocalPos;`
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float toneVar = (vKeyStyle.w - 0.5) * 0.0015;
// Exact Cycles Principled BSDF linear base color (0.016, 0.017, 0.019)
vec3 blackPBT = vec3(0.016, 0.017, 0.019) + toneVar;

const float topSpan = 1.24;
vec2 topUV = vLocalPos.xz / topSpan + 0.5;
float inTop = vTopMask *
  smoothstep(0.02, 0.08, topUV.x) * smoothstep(0.98, 0.92, topUV.x) *
  smoothstep(0.02, 0.08, topUV.y) * smoothstep(0.98, 0.92, topUV.y);

float legendMask = 0.0;
if (inTop > 0.001) {
  vec2 atlasUV = (vec2(vKeyStyle.y, vKeyStyle.z) + clamp(topUV, 0.01, 0.99)) / vec2(16.0, 8.0);
  legendMask = texture2D(uLegendAtlas, atlasUV).a * inTop;
}

vec3 legendCol = vec3(0.42, 0.43, 0.45);
diffuseColor.rgb = mix(blackPBT, legendCol, legendMask * 0.94);`
      )
      // Do not double-count diffuse IBL: Cycles lightMap already contains 100% of
      // direct + indirect diffuse irradiance + neighbor occlusion.
      .replace(
        "#include <lights_fragment_maps>",
        `#include <lights_fragment_maps>
#if defined( RE_IndirectDiffuse )
  iblIrradiance = vec3( 0.0 );
#endif`
      )
      // Do not double-occlude indirectDiffuse with aoMap (neighbor occlusion is already
      // baked into the Cycles diffuse lightmap); apply aoMap only to indirectSpecular.
      .replace(
        "#include <aomap_fragment>",
        `#ifdef USE_AOMAP
  float ambientOcclusion = ( texture2D( aoMap, vAoMapUv ).r - 1.0 ) * aoMapIntensity + 1.0;
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
  #endif
#endif`
      );
  };

  return mat;
}
