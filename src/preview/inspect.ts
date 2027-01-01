import * as THREE from "three";
import { plasticGrainSize, setPlasticGrainSize } from "./materials";
import type { WallFade } from "./materials";

// Inspect mode for the preview wall: tap a keycap, it lifts and spins to the
// centre while the rest of the wall fades out and lighting crossfades to real-time.

export interface Placement {
  x: number;
  z: number;
  key: number;
  bucket: number;
  index: number;
}

export interface InspectHost {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  canvas: HTMLCanvasElement;
  buckets: THREE.InstancedMesh[];
  plate: THREE.Mesh;
  plateMaterial: THREE.MeshBasicMaterial;
  wallMaterial: THREE.MeshPhysicalMaterial;
  inspectMaterial: THREE.MeshPhysicalMaterial;
  realtime: { value: number };
  wallFade: WallFade;
  fullGeometry: THREE.BufferGeometry;
  placements: () => Placement[];
  view: () => { x: number; z: number; h: number };
  requestRender: () => void;
  keyStyle: (key: number) => [number, number, number, number];
}

const ENTER_S = 1.05;
const EXIT_S = 0.95;
const FADE_S = 0.5;
const TAP_PX = 10;
const TAP_MS = 450;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function createInspectMode(host: InspectHost) {
  const { scene, camera, canvas } = host;

  const pivot = new THREE.Group();
  pivot.visible = false;
  const geo = host.fullGeometry.clone();
  const styleArr = new Float32Array(4);
  const styleAttr = new THREE.InstancedBufferAttribute(styleArr, 4);
  const aoUv = geo.getAttribute("uv1");
  if (aoUv) geo.setAttribute("inspectUv", aoUv);
  geo.setAttribute("aKeyStyle", styleAttr);
  // Keep geometry local coordinates for legends; offset the child so the pivot
  // is exactly at the bounding-box center of the full keycap.
  geo.computeBoundingBox();
  const modelCenter = geo.boundingBox!.getCenter(new THREE.Vector3());
  const keyMesh = new THREE.Mesh(geo, host.inspectMaterial);
  keyMesh.position.copy(modelCenter).negate();
  keyMesh.frustumCulled = false;
  pivot.add(keyMesh);
  scene.add(pivot);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Закрыть");
  closeBtn.textContent = "×";
  closeBtn.style.cssText =
    "position:fixed;top:max(14px,env(safe-area-inset-top));right:16px;width:36px;height:36px;border-radius:18px;" +
    "border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:rgba(236,234,228,0.7);" +
    "font-size:22px;line-height:32px;padding:0;opacity:0;pointer-events:none;transition:opacity .35s ease;z-index:5;";
  document.body.appendChild(closeBtn);

  const grainPanel = document.createElement("div");
  grainPanel.className = "grain-scale-control";
  grainPanel.style.cssText =
    "position:fixed;left:50%;transform:translateX(-50%);bottom:max(18px,env(safe-area-inset-bottom));" +
    "width:min(320px,calc(100vw - 32px));padding:10px 16px 6px;border-radius:16px;" +
    "background:rgba(28,29,33,.88);border:1px solid rgba(255,255,255,.12);color:rgba(245,244,238,.88);" +
    "font:13px/1.3 -apple-system,BlinkMacSystemFont,'SF Pro Display',Inter,sans-serif;" +
    "opacity:0;visibility:hidden;pointer-events:none;transition:opacity .25s ease,visibility .25s;z-index:5;" +
    "touch-action:none;user-select:none;-webkit-user-select:none;";
  const grainRow = document.createElement("div");
  grainRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:12px;";
  const grainLabel = document.createElement("label");
  grainLabel.htmlFor = "grain-scale";
  grainLabel.textContent = "Масштаб фактуры";
  const grainValue = document.createElement("output");
  grainValue.htmlFor.add("grain-scale");
  grainValue.style.cssText = "font-variant-numeric:tabular-nums;color:rgba(245,244,238,.65);";
  const grainSlider = document.createElement("input");
  grainSlider.id = "grain-scale";
  grainSlider.type = "range";
  grainSlider.min = "0";
  grainSlider.max = "1000";
  grainSlider.step = "1";
  grainSlider.style.cssText = "display:block;width:100%;height:36px;margin:2px 0 0;touch-action:none;accent-color:#d8d6ce;cursor:pointer;";
  const syncGrain = () => {
    grainSlider.value = String(Math.round(Math.log(plasticGrainSize.value / 2) / Math.log(40 / 2) * 1000));
    const text = plasticGrainSize.value.toFixed(1) + " мм";
    grainValue.textContent = text;
    grainSlider.setAttribute("aria-valuetext", text);
  };
  syncGrain();
  const changeGrain = (persist: boolean) => {
    const t = Number(grainSlider.value) / 1000;
    const mm = t === 0 ? 2 : t === 1 ? 40 : 2 * Math.pow(40 / 2, t);
    setPlasticGrainSize(Math.round(mm * 10) / 10, persist);
    const text = plasticGrainSize.value.toFixed(1) + " мм";
    grainValue.textContent = text;
    grainSlider.setAttribute("aria-valuetext", text);
    host.requestRender();
  };
  grainSlider.addEventListener("input", () => changeGrain(false));
  grainSlider.addEventListener("change", () => changeGrain(true));
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "wheel", "click"]) {
    grainPanel.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  }
  grainRow.append(grainLabel, grainValue);
  grainPanel.append(grainRow, grainSlider);
  document.body.appendChild(grainPanel);

  let grainVisible = false;
  function showGrain(show: boolean) {
    if (show === grainVisible) return;
    grainVisible = show;
    grainPanel.style.opacity = show ? "1" : "0";
    grainPanel.style.visibility = show ? "visible" : "hidden";
    grainPanel.style.pointerEvents = show ? "auto" : "none";
  }

  type Mode = "wall" | "entering" | "inspect" | "exiting";
  let mode: Mode = "wall";
  let animT = 0;
  let fade = 0; // 0 = wall visible, 1 = wall gone
  let selected: Placement | null = null;

  const slot = new THREE.Vector3();
  const centre = new THREE.Vector3();
  let targetScale = 1;
  let userScale = 1;

  const qUser = new THREE.Quaternion();
  const spinAxis = new THREE.Vector3(0, 1, 0);
  let inertiaAxis = new THREE.Vector3(1, 0, 0);
  let inertiaSpeed = 0; // rad/s

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tmpM = new THREE.Matrix4();
  const zeroM = new THREE.Matrix4().makeScale(0, 0, 0);
  const bg = new THREE.Color(0x050506);
  const inspectBg = new THREE.Color(0x0b0c0f);

  // pointer tracking
  const pts = new Map<number, { x: number; y: number }>();
  let downX = 0, downY = 0, downT = 0, moved = false, multi = false;
  let lastX = 0, lastY = 0, lastMoveT = 0;
  let pinchDist = 0;
  let dragging = false;
  let lastRotAxis = new THREE.Vector3(0, 1, 0);
  let lastRotSpeed = 0;

  function pickKey(x: number, y: number): Placement | null {
    // Top-down orthographic camera: screen right = +X, screen down = +Z.
    const v = host.view();
    const wpp = v.h / Math.max(window.innerHeight, 1);
    const wx = v.x + (x - window.innerWidth / 2) * wpp;
    const wz = v.z + (y - window.innerHeight / 2) * wpp;
    let best: Placement | null = null;
    let bestD = Infinity;
    for (const p of host.placements()) {
      const dx = Math.abs(p.x - wx);
      const dz = Math.abs(p.z - wz);
      if (dx <= 0.9075 && dz <= 0.9075) {
        const dd = dx * dx + dz * dz;
        if (dd < bestD) { bestD = dd; best = p; }
      }
    }
    return best;
  }

  function hitsInspected(x: number, y: number) {
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.intersectObject(keyMesh, false).length > 0;
  }

  function computeTargetScale() {
    const v = host.view();
    const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    const screenW = v.h * aspect;
    const screenH = v.h;
    const want = Math.min(screenW * 0.66, screenH * 0.5);
    return want / 1.815;
  }

  function open(p: Placement) {
    selected = p;
    slot.set(p.x, 0, p.z).add(modelCenter);
    const v = host.view();
    centre.set(v.x, 1.2, v.z);
    targetScale = computeTargetScale();
    userScale = 1;
    qUser.identity();
    inertiaSpeed = 0;
    const st = host.keyStyle(p.key);
    styleArr.set(st);
    styleAttr.needsUpdate = true;
    pivot.visible = true;
    mode = "entering";
    animT = 0;
    // hide the wall instance of this key; the full model takes its place
    host.buckets[p.bucket].setMatrixAt(p.index, zeroM);
    host.buckets[p.bucket].instanceMatrix.needsUpdate = true;
    host.requestRender();
  }

  function close() {
    if (mode !== "inspect") return;
    mode = "exiting";
    animT = 0;
    inertiaSpeed = 0;
    closeBtn.style.opacity = "0";
    closeBtn.style.pointerEvents = "none";
    host.requestRender();
  }
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); close(); });

  function applyWallFade() {
    const visible = fade < 0.999;
    for (const b of host.buckets) b.visible = visible;
    host.plate.visible = visible;
    host.wallFade.amount.value = fade;
    host.realtime.value = fade;
    showGrain(mode === "inspect");
    const background = scene.background as THREE.Color;
    background.copy(bg).lerp(inspectBg, fade);
    background.getRGB(fadeColor, THREE.SRGBColorSpace);
    host.wallFade.color.value.set(fadeColor.r, fadeColor.g, fadeColor.b);
  }

  const qSpin = new THREE.Quaternion();
  const qTilt = new THREE.Quaternion();
  const qTmp = new THREE.Quaternion();
  const tiltAxis = new THREE.Vector3(1, 0, 0);
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const fadeColor = { r: 0, g: 0, b: 0 };

  // progress u: 0 = in slot, 1 = presented
  function pose(u: number) {
    const e = easeInOut(u);
    pivot.position.lerpVectors(slot, centre, e);
    pivot.position.y += Math.sin(Math.PI * e) * 0.6;
    const s = 1 + (targetScale * userScale - 1) * e;
    pivot.scale.setScalar(s);
    // one full turn around Y plus a slight tilt that returns to zero
    qSpin.setFromAxisAngle(spinAxis, Math.PI * 2 * e);
    qTilt.setFromAxisAngle(tiltAxis, Math.sin(Math.PI * e) * 0.42);
    pivot.quaternion.copy(qTilt).multiply(qSpin).multiply(qUser);
  }

  function update(dt: number) {
    if (mode === "wall") return;
    if (mode === "entering") {
      animT += dt;
      const u = clamp(animT / ENTER_S, 0, 1);
      fade = clamp(animT / FADE_S, 0, 1);
      fade = fade * fade * (3 - 2 * fade);
      pose(u);
      if (u >= 1) {
        mode = "inspect";
        fade = 1;
        closeBtn.style.opacity = "1";
        closeBtn.style.pointerEvents = "auto";
      }
    } else if (mode === "exiting") {
      animT += dt;
      const u = clamp(animT / EXIT_S, 0, 1);
      // lighting and wall return during the second half, when the key faces up again
      const f = clamp((animT - (EXIT_S - FADE_S - 0.15)) / FADE_S, 0, 1);
      fade = 1 - f * f * (3 - 2 * f);
      // unwind user rotation gradually so it lands aligned
      if (u < 1) {
        const k = Math.exp(-dt * 6);
        qUser.slerp(new THREE.Quaternion(), 1 - k);
      }
      pose(1 - u);
      if (u >= 1) {
        mode = "wall";
        fade = 0;
        pivot.visible = false;
        if (selected) {
          tmpM.makeTranslation(selected.x, 0, selected.z);
          host.buckets[selected.bucket].setMatrixAt(selected.index, tmpM);
          host.buckets[selected.bucket].instanceMatrix.needsUpdate = true;
        }
        selected = null;
      }
    } else if (mode === "inspect") {
      if (!dragging && inertiaSpeed > 0.01) {
        qTmp.setFromAxisAngle(inertiaAxis, inertiaSpeed * dt);
        qUser.premultiply(qTmp);
        inertiaSpeed *= Math.exp(-dt * 2.6);
      } else if (!dragging) inertiaSpeed = 0;
      pose(1);
    }
    applyWallFade();
  }

  function busy() {
    if (mode === "wall") return false;
    if (mode === "inspect") return dragging || pts.size > 0 || inertiaSpeed > 0.01;
    return true;
  }

  // Returns true if the event was consumed by inspect mode.
  function onDown(e: PointerEvent) {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode === "wall") {
      if (pts.size === 1) {
        downX = e.clientX; downY = e.clientY; downT = performance.now(); moved = false; multi = false;
      } else multi = true;
      return false;
    }
    if (mode !== "inspect") return true;
    if (pts.size === 1) {
      dragging = true;
      inertiaSpeed = 0;
      lastX = e.clientX; lastY = e.clientY; lastMoveT = performance.now();
      downX = e.clientX; downY = e.clientY; downT = performance.now(); moved = false; multi = false;
      lastRotSpeed = 0;
    } else if (pts.size === 2) {
      multi = true;
      const a = Array.from(pts.values());
      pinchDist = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    }
    host.requestRender();
    return true;
  }

  function onMove(e: PointerEvent) {
    if (!pts.has(e.pointerId)) return false;
    if (mode === "wall") {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > TAP_PX) moved = true;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return false;
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (mode !== "inspect") return true;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > TAP_PX) moved = true;
    if (pts.size === 2) {
      const a = Array.from(pts.values());
      const d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
      if (pinchDist > 8 && d > 8) userScale = clamp(userScale * (d / pinchDist), 0.7, 1.6);
      pinchDist = d;
    } else if (pts.size === 1 && dragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      camera.getWorldQuaternion(qTilt);
      camRight.set(1, 0, 0).applyQuaternion(qTilt);
      camUp.set(0, 1, 0).applyQuaternion(qTilt);
      const sensitivity = Math.PI / Math.max(180, Math.min(window.innerWidth, window.innerHeight) * 0.85);
      const distance = Math.hypot(dx, dy);
      const now = performance.now();
      const dtm = Math.max(now - lastMoveT, 1) / 1000;
      if (distance > 0) {
        // Horizontal drag -> camera up; vertical drag -> camera right.
        // Premultiplication applies both in fixed world/camera space.
        lastRotAxis.copy(camUp).multiplyScalar(dx).addScaledVector(camRight, dy).normalize();
        qTmp.setFromAxisAngle(lastRotAxis, distance * sensitivity);
        qUser.premultiply(qTmp).normalize();
        lastRotSpeed = distance * sensitivity / dtm;
      }
      lastMoveT = now;
      lastX = e.clientX; lastY = e.clientY;
    }
    host.requestRender();
    return true;
  }

  function onUp(e: PointerEvent) {
    const had = pts.has(e.pointerId);
    pts.delete(e.pointerId);
    if (!had) return mode !== "wall";
    const isTap = !moved && !multi && performance.now() - downT < TAP_MS;
    if (mode === "wall") {
      if (pts.size === 0 && isTap) {
        const p = pickKey(e.clientX, e.clientY);
        if (p) { open(p); return true; }
      }
      return false;
    }
    if (pts.size < 2) pinchDist = 0;
    if (pts.size === 0) {
      dragging = false;
      if (performance.now() - lastMoveT < 80 && lastRotSpeed > 0.2) {
        inertiaAxis.copy(lastRotAxis);
        inertiaSpeed = Math.min(lastRotSpeed, 14);
      }
      if (mode === "inspect" && isTap && !hitsInspected(e.clientX, e.clientY)) close();
    } else if (pts.size === 1) {
      const a = Array.from(pts.values())[0];
      lastX = a.x; lastY = a.y;
      lastRotSpeed = 0;
      lastMoveT = performance.now();
    }
    host.requestRender();
    return true;
  }

  function hideSelected() {
    if (!selected || mode === "wall") return;
    host.buckets[selected.bucket].setMatrixAt(selected.index, zeroM);
    host.buckets[selected.bucket].instanceMatrix.needsUpdate = true;
  }


  return {
    hideSelected,
    onDown,
    onMove,
    onUp,
    update,
    busy,
    active: () => mode !== "wall",
    mode: () => mode,
  };
}
