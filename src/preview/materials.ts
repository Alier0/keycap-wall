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

// Clear the obsolete texture-scale setting left by earlier preview versions.
try {
  localStorage.removeItem("keycap-preview-grain-mm");
} catch {
  // Storage can be unavailable in private browsing.
}

// Physically-based black matte PBT material driven by Cycles-baked diffuse lightmap,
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
    roughness: 0.59,
    metalness: 0.0,
    ior: 1.57,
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

  mat.specularColor.set(0xffffff);
  mat.customProgramCacheKey = () => "keycap-plastic-plain-strip-v1";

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
    // The specular key light is added afterwards from the same upper-left direction.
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

    // Specular reflection aligned with the upper-left key softbox used for the Cycles bake.
    // Analytical evaluation needs no extra lights, textures, or render passes on mobile.
    shader.fragmentShader = shader.fragmentShader.replace(
      "vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;",
      `vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
{
  vec3 stripWorldN = normalize(normal * mat3(viewMatrix));
  vec3 stripWorldV = normalize(geometryViewDir * mat3(viewMatrix));
  // Blender key position (-0.18, 0.17, 0.24) m converted to Three.js Y-up.
  const vec3 keyLightPos = vec3(-0.180, 0.240, -0.170);
  vec3 keyL = normalize(keyLightPos - vLocalPos * 0.01);
  vec3 keyH = normalize(keyL + stripWorldV);
  // Peak reflection occurs where the surface normal equals the half-vector.
  float keyAngle = atan(length(cross(stripWorldN, keyH)), dot(stripWorldN, keyH));

  float stripRough = clamp((roughnessFactor - 0.38) / 0.21, 0.0, 1.0);
  float stripCore = 0.155;
  float stripEdge = 0.310 + 0.075 * stripRough;
  float stripDistance = keyAngle;
  float stripAA = min(fwidth(keyAngle), 0.22);
  float stripBand = 1.0 - smoothstep(
    max(0.0, stripCore - stripAA * 0.5),
    stripEdge + stripAA * 0.5,
    stripDistance
  );
  // Preserve energy when the narrow reflection is filtered over a larger footprint.
  stripBand *= stripEdge / (stripEdge + stripAA * 0.28);

  float stripSide = smoothstep(0.0, 0.20, dot(stripWorldN, keyL));
  float stripRim = smoothstep(7.325, 7.415, vLocalPos.y * 10.0);
  float stripAO = 1.0;
  #ifdef USE_AOMAP
    stripAO = texture2D(aoMap, vAoMapUv).r;
  #endif
  vec3 stripF0 = material.specularColor;
  float stripNdotV = saturate(dot(normal, geometryViewDir));
  vec3 stripFresnel = stripF0 + (vec3(1.0) - stripF0) * pow(1.0 - stripNdotV, 5.0);
  float stripRadiance = mix(6.75, 5.0, stripRough);
  vec3 stripReflection = stripFresnel * stripRadiance *
    stripBand * stripSide * stripRim * stripAO * (1.0 - legendMask);
  totalSpecular += stripReflection;
}`
    );

  };

  return mat;
}


// Inspected key: same PBT, crossfading from baked lighting to world-space real-time
// lighting. Only rotation-independent AO remains baked in the final state.
export function createInspectKeycapMaterial(
  legendAtlas: THREE.Texture,
  lightMap: THREE.Texture,
  aoMap: THREE.Texture,
  lightMapScale: number,
  inspectAO: THREE.Texture | null = null
): { material: THREE.MeshPhysicalMaterial; realtime: { value: number } } {
  const mat = createCyclesMatchedKeycapMaterial(legendAtlas, lightMap, aoMap, lightMapScale);
  const realtime = { value: 0 };
  const baseCompile = mat.onBeforeCompile;
  mat.side = THREE.FrontSide;
  mat.customProgramCacheKey = () => ("keycap-inspect-soft-pbt-v3");
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  white.needsUpdate = true;

  mat.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(mat, shader, renderer);
    shader.uniforms.uRealtime = realtime;
    shader.uniforms.uInspectAO = { value: inspectAO ?? white };

    const replace = (source: string, a: string, b: string) => {
      if (!source.includes(a)) throw new Error("inspect shader anchor missing: " + a);
      return source.split(a).join(b);
    };

    shader.vertexShader = replace(shader.vertexShader, "#include <common>", [
      "#include <common>",
      "varying vec3 vInspectPos;",
      "varying vec2 vInspectUv;",
      "varying vec3 vInspectNormal;",
      "varying vec3 vInspectOffset;",
      "varying vec3 vInspectTop;",
    ].join("\n"));
    shader.vertexShader = replace(shader.vertexShader, "#include <begin_vertex>", [
      "#include <begin_vertex>",
      "vInspectPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
      "vInspectUv = inspectUv;",
      "vInspectNormal = normal;",
      "vInspectTop = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));",
      "vInspectOffset = mat3(modelMatrix) * (position - vec3(0.0, 0.38, 0.0)) / max(length(modelMatrix[0].xyz), 0.0001);",
    ].join("\n"));
    shader.vertexShader = replace(shader.vertexShader, "varying vec2 vInspectUv;", "attribute vec2 inspectUv;\nvarying vec2 vInspectUv;");

    let f = shader.fragmentShader;
    f = replace(f, "#include <common>", [
      "#include <common>",
      "uniform float uRealtime;",
      "uniform sampler2D uInspectAO;",
      "varying vec3 vInspectOffset;",
      "varying vec3 vInspectTop;",
      "varying vec3 vInspectPos;",
      "varying vec2 vInspectUv;",
      "varying vec3 vInspectNormal;",
      "float inspectBevelFade() {",
      "  return smoothstep(0.94, 0.995, dot(normalize(vInspectTop), normalize(vec3(0.0, 1.0, 0.0))));",
      "}",
    ].join("\n"));

    let maps = THREE.ShaderChunk.lights_fragment_maps;
    maps = replace(maps, "vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;",
      "vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity * (1.0 - uRealtime);");
    maps = replace(maps, "iblIrradiance += getIBLIrradiance( geometryNormal );",
      "iblIrradiance += getIBLIrradiance( geometryNormal ) * uRealtime * 0.85;");
    // Nearby, broadly diffused studio lights: reflections vary across the flat top
    // even though the inspection camera is orthographic. Diffuse lighting is unchanged.
    maps = replace(maps, "radiance += getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );", [
      "#if defined( ENVMAP_TYPE_CUBE_UV )",
      "vec3 inspectRadianceBase = getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );",
      "if (uRealtime > 0.0) {",
      "  vec3 inspectR = reflect(-geometryViewDir * mat3(viewMatrix), geometryNormal * mat3(viewMatrix));",
      "  inspectR = normalize(inspectR - vInspectOffset * 0.72);",
      "  vec3 inspectEnvR = envMapRotation * inspectR;",
      "  vec3 inspectBlur = 0.60 * textureCubeUV(envMap, inspectEnvR, max(material.roughness, 0.85)).rgb",
      "    + 0.40 * textureCubeUV(envMap, inspectEnvR, 1.0).rgb;",
      "  inspectBlur *= envMapIntensity;",
      "  float inspectLum = dot(inspectBlur, vec3(0.2126, 0.7152, 0.0722));",
      "  inspectBlur /= 1.0 + inspectLum / 1.6;",
      "  vec3 inspectGradN = normalize(vec3(-0.70, 0.0, -0.70));",
      "  float inspectEnvFalloff = mix(0.42, 1.55, smoothstep(-0.9, 0.9, dot(vInspectOffset, inspectGradN)));",
      "  float inspectUnder = 1.0 - smoothstep(-0.15, 0.35, normalize(vInspectNormal).y);",
      "  vec3 inspectAdjusted = mix(inspectBlur * inspectEnvFalloff, inspectRadianceBase, inspectUnder);",
      "  radiance += mix(inspectRadianceBase, inspectAdjusted, uRealtime * (1.0 - smoothstep(7.325, 7.415, vLocalPos.y * 10.0) * (1.0 - smoothstep(0.985, 0.999, normalize(vInspectNormal).y)) * inspectBevelFade()));",
      "} else {",
      "  radiance += inspectRadianceBase;",
      "}",
      "#endif",
    ].join("\n"));
    f = replace(f, "#include <lights_fragment_maps>", maps);

    f = replace(f, "vec3 keyL = normalize(keyLightPos - vLocalPos * 0.01);",
      "vec3 keyL = normalize(mix(normalize(keyLightPos - vLocalPos * 0.01), normalize(vec3(-0.180, 0.240, -0.170)), uRealtime));");
    // Printed legend and body share the same dielectric reflection in real time.
    // Combine the legend and body into one albedo layer under the same reflection.
    f = replace(f, "  float stripSide = smoothstep(0.0, 0.20, dot(stripWorldN, keyL));", [
      "  float inspectOriginalBand = stripBand;",
      "  if (uRealtime > 0.0) {",
      "    vec3 softKeyL = normalize(normalize(vec3(-0.180, 0.240, -0.170)) - vInspectOffset * 0.85);",
      "    vec3 softKeyH = normalize(softKeyL + stripWorldV);",
      "    float softCos = clamp(dot(stripWorldN, softKeyH), -1.0, 1.0);",
      "    float softAngle2 = 2.0 * (1.0 - softCos) / max(1.0 + softCos, 0.05);",
      "    float softBand = exp(-softAngle2 / (2.0 * 0.27 * 0.27));",
      "    stripBand = mix(stripBand, softBand, uRealtime);",
      "  }",
      "  float stripSide = smoothstep(0.0, 0.20, dot(stripWorldN, keyL));",
    ].join("\n"));

    const pbtF0 = "0.0492";
    f = replace(f, "  float stripRadiance = mix(6.75, 5.0, stripRough);",
      "  vec3 inspectOriginalFresnel = stripFresnel;\n" +
      "  stripF0 = mix(stripF0, vec3(" + pbtF0 + "), uRealtime);\n" +
      "  stripFresnel = stripF0 + (vec3(1.0) - stripF0) * pow(1.0 - stripNdotV, 5.0) * (1.0 - 0.59 * uRealtime);\n" +
      "  float stripRadiance = mix(mix(6.75, 5.0, stripRough), 1.05, uRealtime);");

    f = replace(f, "stripBand * stripSide * stripRim * stripAO * (1.0 - legendMask);",
      "stripBand * stripSide * stripRim * mix(stripAO, texture2D(uInspectAO, vInspectUv).r, uRealtime) * mix(1.0 - legendMask, 1.0, uRealtime) * mix(1.0, smoothstep(-0.1, 0.25, normalize(vInspectNormal).y), uRealtime);");

    // Blend complete reflections, preserving the original highlight on the curved bevel.
    f = replace(f, "vec3 stripReflection = stripFresnel * stripRadiance *", [
      "float inspectSoftAmount = (1.0 - smoothstep(7.325, 7.415, vLocalPos.y * 10.0) * (1.0 - smoothstep(0.985, 0.999, normalize(vInspectNormal).y)) * inspectBevelFade());",
      "vec3 inspectOriginalLight = inspectOriginalFresnel * mix(6.75, 5.0, stripRough) * inspectOriginalBand;",
      "vec3 inspectSoftLight = stripFresnel * stripRadiance * stripBand;",
      "vec3 stripReflection = mix(inspectSoftLight, inspectOriginalLight, uRealtime * (1.0 - inspectSoftAmount)) *",
    ].join("\n"));

    f = replace(f, "  totalSpecular += stripReflection;\n}", [
      "  totalSpecular += stripReflection;",
      "  if (uRealtime > 0.0) {",
      "    // Smoothly limit the combined reflection to a matte dielectric level.",
      "    float pbtFresnel = 0.0492 + (1.0 - 0.0492) * 0.41 * pow(1.0 - stripNdotV, 5.0);",
      "    float pbtLimit = pbtFresnel * 2.2;",
      "    float specLum = max(dot(totalSpecular, vec3(0.2126, 0.7152, 0.0722)), 0.0);",
      "    float limitedLum = pbtLimit * (1.0 - exp(-specLum / pbtLimit));",
      "    vec3 limitedSpec = totalSpecular * (specLum > 0.000001 ? limitedLum / specLum : 1.0);",
      "    float specUnder = 1.0 - smoothstep(-0.15, 0.35, normalize(vInspectNormal).y);",
      "    totalSpecular = mix(totalSpecular, limitedSpec, uRealtime * (1.0 - smoothstep(7.325, 7.415, vLocalPos.y * 10.0) * (1.0 - smoothstep(0.985, 0.999, normalize(vInspectNormal).y)) * inspectBevelFade()) * (1.0 - specUnder));",
      "  }",
      "}",
    ].join("\n"));

    f = replace(f, "vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;", [
      "if (uRealtime > 0.0) {",
      "  vec3 rtN = normalize(normal * mat3(viewMatrix));",
      "  vec3 rtL = normalize(vec3(-0.180, 0.240, -0.170));",
      "  float rtAo = texture2D(uInspectAO, vInspectUv).r;",
      "  float rtDiffuse = max(dot(rtN, rtL), 0.0);",
      "  float underside = 1.0 - smoothstep(-0.15, 0.35, normalize(vInspectNormal).y);",
      "  float rtOcc = mix(1.0, mix(rtAo * rtAo, pow(rtAo, 1.25), underside), uRealtime);",
      "  // Soft studio fill from the viewer makes the underside readable without changing its material.",
      "  vec3 fillL = normalize(vec3(-0.35, 0.85, 0.40));",
      "  float fillDiffuse = (0.55 + 0.75 * max(dot(rtN, fillL), 0.0)) * underside;",
      "  // Fill the shadow side so the printed legend stays visible when the top turns away from the key.",
      "  float shadowSide = 1.0 - smoothstep(0.20, 0.70, dot(rtN, rtL));",
      "  float upperTop = smoothstep(0.35, 0.85, normalize(vInspectNormal).y);",
      "  fillDiffuse += shadowSide * upperTop * (0.30 + 0.55 * max(dot(rtN, fillL), 0.0));",
      "  reflectedLight.indirectDiffuse += diffuseColor.rgb * (rtDiffuse * 0.72 + fillDiffuse) * uRealtime;",
      "  reflectedLight.indirectDiffuse *= rtOcc;",
      "  reflectedLight.indirectSpecular *= mix(1.0, rtAo, uRealtime);",
      "  vec3 fillSpec = diffuseColor.rgb * underside * (0.30 + 0.65 * max(dot(rtN, fillL), 0.0));",
      "  reflectedLight.indirectSpecular += fillSpec * rtOcc * uRealtime;",
      "}",
      "vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;",
    ].join("\n"));
    shader.fragmentShader = f;
  };
  return { material: mat, realtime };
}

// Smooth fade of the remaining wall into the background. The wall stays opaque
// and writes depth, so overlapping keycaps never show through one another.
export interface WallFade {
  amount: { value: number };
  color: { value: THREE.Vector3 };
}
export function createWallFade(): WallFade {
  return { amount: { value: 0 }, color: { value: new THREE.Vector3() } };
}
export function applyWallFadeShader(mat: THREE.Material, fade: WallFade) {
  const baseCompile = mat.onBeforeCompile;
  const baseKey = mat.customProgramCacheKey();
  mat.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(mat, shader, renderer);
    shader.uniforms.uWallFade = fade.amount;
    shader.uniforms.uWallFadeColor = fade.color;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uWallFade;\nuniform vec3 uWallFadeColor;")
      .replace("#include <colorspace_fragment>", "#include <colorspace_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, uWallFadeColor, uWallFade);");
  };
  mat.customProgramCacheKey = () => baseKey + "-wall-fade-v1";
}
