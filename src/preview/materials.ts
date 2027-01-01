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

export type PlasticVariantId = "abs" | "middle" | "pbt";

export interface PlasticVariant {
  id: PlasticVariantId;
  label: string;
  roughness: number;
  ior: number;
  specularIntensity: number;
  roughnessVariation: number;
  microNormal: number;
}

// Dielectric injection-molded plastics. F0 = ((ior - 1) / (ior + 1))².
export const PLASTIC_VARIANTS: PlasticVariant[] = [
  { id: "abs", label: "ABS сатин", roughness: 0.38, ior: 1.54, specularIntensity: 1.0,
    roughnessVariation: 0.020, microNormal: 0.018 },
  { id: "middle", label: "Полуматовый", roughness: 0.47, ior: 1.55, specularIntensity: 1.0,
    roughnessVariation: 0.028, microNormal: 0.028 },
  { id: "pbt", label: "PBT матовый", roughness: 0.59, ior: 1.57, specularIntensity: 1.0,
    roughnessVariation: 0.036, microNormal: 0.042 },
];
export const DEFAULT_PLASTIC_VARIANT: PlasticVariantId = "middle";

export function loadPlasticGrainTexture(url: string, maxAniso: number): Promise<THREE.Texture> {
  return new THREE.TextureLoader().loadAsync(url).then((tex) => {
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(maxAniso, 4);
    tex.needsUpdate = true;
    return tex;
  });
}

export function applyPlasticVariant(mat: THREE.MeshPhysicalMaterial, variant: PlasticVariant): void {
  mat.roughness = variant.roughness;
  mat.ior = variant.ior;
  mat.metalness = 0;
  mat.specularIntensity = variant.specularIntensity;
  mat.specularColor.set(0xffffff);
  const detail = mat.userData.plasticDetail as { value: THREE.Vector2 } | undefined;
  if (detail) detail.value.set(variant.roughnessVariation, variant.microNormal);
  mat.userData.plasticVariant = variant.id;
}

// Physically-based black satin PBT material driven by Cycles-baked diffuse lightmap,
// neighbor-occluded Cycles AO map, and matching Cycles studio HDRI PMREM.
// No fake emissive rim hacks or artificial wall gradients.
export function createCyclesMatchedKeycapMaterial(
  legendAtlas: THREE.Texture,
  lightMap: THREE.Texture,
  aoMap: THREE.Texture,
  lightMapScale: number,
  grainTexture: THREE.Texture | null = null
): THREE.MeshPhysicalMaterial {
  lightMap.channel = 0;
  aoMap.channel = 0;

  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.47,
    metalness: 0.0,
    ior: 1.55,
    specularIntensity: 1.0,
    clearcoat: 0.0,
    envMapIntensity: 1.0,
    lightMap,
    // Three.js divides lightMap irradiance by PI in RE_IndirectDiffuse_Physical,
    // whereas Cycles DIFFUSE bake already stores irradiance/PI (Lambertian exitance for albedo=1).
    lightMapIntensity: lightMapScale * Math.PI,
    aoMap,
    aoMapIntensity: 1.0,
  });

  const detailUniform = { value: new THREE.Vector2() };
  mat.userData.plasticDetail = detailUniform;
  applyPlasticVariant(mat, PLASTIC_VARIANTS.find((v) => v.id === DEFAULT_PLASTIC_VARIANT)!);
  mat.customProgramCacheKey = () => grainTexture ? "keycap-plastic-grain-strip-v1" : "keycap-plastic-plain-strip-v1";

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
    // The studio HDRI is brightest overhead, making the upward-facing top much
    // lighter than the walls. Fade that overhead contribution across the bevel.
    // The separate left strip light is added afterwards and remains unchanged.
    shader.fragmentShader = shader.fragmentShader.replace(
      "vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;",
      `{
  vec3 overheadN = normalize(normal * mat3(viewMatrix));
  float overhead = smoothstep(0.30, 0.98, overheadN.y);
  reflectedLight.indirectSpecular *= mix(1.0, 0.43, overhead);
  float overheadDiffuse = mix(1.0, 0.70, overhead);
  reflectedLight.indirectDiffuse *= mix(overheadDiffuse, 1.0, legendMask);
}
vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;`
    );

    // Narrow left studio strip light: a long, uniform reflection along the left bevel.
    // Analytical evaluation needs no extra lights, textures, or render passes on mobile.
    shader.fragmentShader = shader.fragmentShader.replace(
      "vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;",
      `vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
{
  vec3 stripWorldN = normalize(normal * mat3(viewMatrix));
  vec3 stripWorldV = normalize(geometryViewDir * mat3(viewMatrix));
  vec3 stripR = reflect(-stripWorldV, stripWorldN);
  float stripRadial = length(stripR.xz);
  float stripAngle = 0.5 * atan(stripRadial, stripR.y);
  float stripLeft = -stripR.x / max(stripRadial, 0.00001);

  float stripRough = clamp((roughnessFactor - 0.38) / 0.21, 0.0, 1.0);
  float stripCore = 0.155;
  float stripEdge = 0.310 + 0.075 * stripRough;
  float stripDistance = abs(stripAngle - 0.455);
  float stripAA = min(fwidth(stripAngle), 0.22);
  float stripBand = 1.0 - smoothstep(
    max(0.0, stripCore - stripAA * 0.5),
    stripEdge + stripAA * 0.5,
    stripDistance
  );
  // Preserve energy when the narrow reflection is filtered over a larger footprint.
  stripBand *= stripEdge / (stripEdge + stripAA * 0.28);

  float stripSide = smoothstep(0.28, 0.72, stripLeft);
  float stripRim = smoothstep(7.325, 7.415, vLocalPos.y * 10.0);
  float stripAO = 1.0;
  #ifdef USE_AOMAP
    stripAO = texture2D(aoMap, vAoMapUv).r;
  #endif
  vec3 stripF0 = material.specularColor;
  float stripNdotV = saturate(dot(normal, geometryViewDir));
  vec3 stripFresnel = stripF0 + (vec3(1.0) - stripF0) * pow(1.0 - stripNdotV, 5.0);
  float stripRadiance = mix(13.5, 10.0, stripRough);
  vec3 stripReflection = stripFresnel * stripRadiance *
    stripBand * stripSide * stripRim * stripAO * (1.0 - legendMask);
  totalSpecular += stripReflection;
}`
    );

    if (grainTexture) {
      shader.uniforms.uPlasticGrain = { value: grainTexture };
      shader.uniforms.uPlasticDetail = detailUniform;

      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
varying vec3 vMicroNormal;
varying mat3 vMicroToView;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
vMicroNormal = normal;
mat4 microMatrix = modelViewMatrix;
#ifdef USE_INSTANCING
  microMatrix = modelViewMatrix * instanceMatrix;
#endif
vMicroToView = mat3(microMatrix);`);

      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
uniform sampler2D uPlasticGrain;
uniform vec2 uPlasticDetail;
varying vec3 vMicroNormal;
varying mat3 vMicroToView;`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
// One world unit = 10 mm. The packed texture repeats every 4 mm.
vec3 plasticMm = vLocalPos * 10.0;
const float plasticTileMm = 4.0;
vec3 plasticP = plasticMm / plasticTileMm;
vec3 plasticW = pow(abs(normalize(vMicroNormal)), vec3(4.0));
plasticW /= max(plasticW.x + plasticW.y + plasticW.z, 0.00001);
vec3 grainX = texture2D(uPlasticGrain, plasticP.zy).rgb * 2.0 - 1.0;
vec3 grainY = texture2D(uPlasticGrain, plasticP.xz).rgb * 2.0 - 1.0;
vec3 grainZ = texture2D(uPlasticGrain, plasticP.xy).rgb * 2.0 - 1.0;
float plasticFootprint = max(length(dFdx(plasticMm)), length(dFdy(plasticMm)));
// Fade unresolved microdetail before it can sparkle on a phone screen.
float plasticFade = 1.0 - smoothstep(0.035, 0.110, plasticFootprint);
float plasticVariation = plasticW.x * grainX.b + plasticW.y * grainY.b + plasticW.z * grainZ.b;
roughnessFactor = clamp(roughnessFactor + plasticVariation * uPlasticDetail.x, 0.05, 1.0);`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
float plasticTexelScale = 4.0;
vec3 plasticGradient =
  plasticW.x * vec3(0.0, grainX.g, grainX.r) +
  plasticW.y * vec3(grainY.r, 0.0, grainY.g) +
  plasticW.z * vec3(grainZ.r, grainZ.g, 0.0);
plasticGradient *= plasticTexelScale * uPlasticDetail.y * plasticFade * (1.0 - 0.65 * legendMask);
vec3 plasticGradientView = vMicroToView * plasticGradient;
plasticGradientView -= normal * dot(normal, plasticGradientView);
normal = normalize(normal - plasticGradientView);`);
    }

  };

  return mat;
}
