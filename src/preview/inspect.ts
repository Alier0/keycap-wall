import * as THREE from "three";
import type { WallFade } from "./materials";

// Inspect mode for the preview wall: tap a keycap, it floats and tumbles toward the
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

const ENTER_S = 1.25;
const EXIT_S = 1.15;
const FADE_S = 0.5;
const TAP_PX = 10;
const TAP_MS = 450;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const smooth = (t: number) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
function clamp01(t: number) { return Math.max(0, Math.min(1, t)); }

interface Flight {
  duration: number;
  rotations: THREE.Quaternion[];
  lateral: THREE.Vector2;
  lift: number;
  axis: THREE.Vector3;
  turns: number;
}

function rotationVector(q: THREE.Quaternion, out: THREE.Vector3) {
  const sign = q.w < 0 ? -1 : 1;
  const x = q.x * sign, y = q.y * sign, z = q.z * sign, w = q.w * sign;
  const len = Math.hypot(x, y, z);
  if (len < 1e-8) return out.set(0, 0, 0);
  return out.set(x, y, z).multiplyScalar((2 * Math.atan2(len, w)) / len);
}

// Precompute each flight so the motion is identical at any frame rate.
function createFlight(start: THREE.Quaternion, returning: boolean): Flight {
  let seed = Math.floor(Math.random() * 4294967296) >>> 0;
  const rand = () => {
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randomAxis = () => {
    const y = rand() * 2 - 1;
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(1 - y * y);
    return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
  };

  const duration = returning ? 1.05 + rand() * 0.15 : 1.12 + rand() * 0.26;
  const axis = randomAxis();
  let second = randomAxis();
  second.addScaledVector(axis, -second.dot(axis));
  if (second.lengthSq() < 1e-6) {
    second.set(Math.abs(axis.x) < 0.8 ? 1 : 0, Math.abs(axis.x) < 0.8 ? 0 : 1, 0);
    second.addScaledVector(axis, -second.dot(axis));
  }
  second.normalize();

  const sign = rand() < 0.5 ? -1 : 1;
  const turns = sign * (returning ? 0.28 + rand() * 0.30 : 0.60 + rand() * 0.80);
  const settleAt = returning ? 0.38 : 0.48 + rand() * 0.06;
  const damping = 1.5 + rand() * 0.9;
  const precession = (rand() < 0.5 ? -1 : 1) * (0.45 + rand() * 0.4);
  const phase = rand() * Math.PI * 2;
  const wobble = 0.18 + rand() * 0.16;
  const lateralAngle = rand() * Math.PI * 2;
  const lateral = new THREE.Vector2(Math.cos(lateralAngle), Math.sin(lateralAngle))
    .multiplyScalar(returning ? 0.035 + rand() * 0.025 : 0.055 + rand() * 0.035);

  const steps = 240;
  const h = duration / steps;
  const freeTime = duration * settleAt;
  const initialSpeed = turns * Math.PI * 2 * damping / (1 - Math.exp(-damping * freeTime));
  const rotations: THREE.Quaternion[] = [start.clone()];
  const q = start.clone();
  const dq = new THREE.Quaternion();
  const omega = new THREE.Vector3();
  const movingAxis = new THREE.Vector3();
  const error = new THREE.Vector3();
  const a0 = new THREE.Vector3();
  const b0 = new THREE.Vector3();

  const velocity = (t: number, out: THREE.Vector3) => {
    const p = t / freeTime;
    movingAxis.copy(axis).applyAxisAngle(second, precession * Math.sin(Math.PI * p));
    out.copy(movingAxis)
      .addScaledVector(second, wobble * Math.sin(phase + Math.PI * 2 * p))
      .normalize()
      .multiplyScalar(initialSpeed * Math.exp(-damping * t));
    // Returning flight starts gently from rest.
    if (returning) out.multiplyScalar(smooth(t / 0.16));
    return out;
  };

  let springStarted = false;
  for (let i = 1; i <= steps; i++) {
    const t = i * h;
    if (t <= freeTime + 1e-9) {
      velocity(t - h * 0.5, omega);
      const angle = omega.length() * h;
      if (angle > 1e-10) {
        dq.setFromAxisAngle(movingAxis.copy(omega).normalize(), angle);
        q.premultiply(dq).normalize();
      }
    } else {
      if (!springStarted) {
        springStarted = true;
        rotationVector(q, a0);
        velocity(freeTime - h * 0.5, omega);
      }
      // Analytical critically damped spring, retaining the free flight's velocity.
      const elapsed = Math.max(0, t - freeTime);
      const omegaSpring = returning ? 13.5 : 12.5;
      const w = omegaSpring * (1.25 / duration);
      b0.copy(omega).addScaledVector(a0, w);
      error.copy(a0).addScaledVector(b0, elapsed).multiplyScalar(Math.exp(-w * elapsed));
      // Remove only the negligible residual near the end.
      error.multiplyScalar(1 - smooth((t / duration - 0.90) / 0.10));
      const angle = error.length();
      if (angle > 1e-9) q.setFromAxisAngle(movingAxis.copy(error).divideScalar(angle), angle);
      else q.identity();
    }
    rotations.push(q.clone());
  }
  rotations[steps].identity();
  return { duration, rotations, lateral, lift: 0.45 + rand() * 0.35, axis, turns };
}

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

  let flight: Flight | null = null;
  const identityQ = new THREE.Quaternion();

  function open(p: Placement) {
    selected = p;
    slot.set(p.x, 0, p.z).add(modelCenter);
    const v = host.view();
    centre.set(v.x, 1.2, v.z);
    targetScale = computeTargetScale();
    userScale = 1;
    qUser.identity();
    inertiaSpeed = 0;
    flight = createFlight(identityQ, false);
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
    flight = createFlight(qUser.clone(), true);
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
    const background = scene.background as THREE.Color;
    background.copy(bg).lerp(inspectBg, fade);
    background.getRGB(fadeColor, THREE.SRGBColorSpace);
    host.wallFade.color.value.set(fadeColor.r, fadeColor.g, fadeColor.b);
  }

  const qTilt = new THREE.Quaternion();
  const qTmp = new THREE.Quaternion();
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const fadeColor = { r: 0, g: 0, b: 0 };

  const corners: THREE.Vector3[] = [];
  {
    const bb = geo.boundingBox!;
    for (let i = 0; i < 8; i++) {
      corners.push(new THREE.Vector3(
        i & 1 ? bb.max.x : bb.min.x,
        i & 2 ? bb.max.y : bb.min.y,
        i & 4 ? bb.max.z : bb.min.z
      ).sub(modelCenter));
    }
  }
  const corner = new THREE.Vector3();

  function sampleFlight(f: Flight, u: number, out: THREE.Quaternion) {
    const x = clamp(u, 0, 1) * (f.rotations.length - 1);
    const i = Math.min(Math.floor(x), f.rotations.length - 2);
    return out.copy(f.rotations[i]).slerp(f.rotations[i + 1], x - i).normalize();
  }

  // Keep the rotating key inside the viewport without jumping at the start,
  // where a tapped key may already be partly cut off by the screen edge.
  function containFlight(weight: number) {
    if (weight <= 0) return;
    const v = host.view();
    const halfH = v.h * 0.5;
    const halfW = halfH * window.innerWidth / Math.max(window.innerHeight, 1);
    camera.getWorldQuaternion(qTilt);
    camRight.set(1, 0, 0).applyQuaternion(qTilt);
    camUp.set(0, 1, 0).applyQuaternion(qTilt);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of corners) {
      corner.copy(c).multiplyScalar(pivot.scale.x).applyQuaternion(pivot.quaternion);
      const x = corner.dot(camRight), y = corner.dot(camUp);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const margin = Math.min(halfW, halfH) * 0.035;
    const availX = Math.max(0.01, (halfW - margin) * 2);
    const availY = Math.max(0.01, (halfH - margin) * 2);
    const fit = Math.min(1, availX / Math.max(maxX - minX, 1e-6), availY / Math.max(maxY - minY, 1e-6));
    const scaleFit = 1 + (fit - 1) * weight;
    if (scaleFit < 1) {
      pivot.scale.multiplyScalar(scaleFit);
      minX *= scaleFit; maxX *= scaleFit; minY *= scaleFit; maxY *= scaleFit;
    }
    const cx = (pivot.position.x - v.x) * camRight.x + (pivot.position.z - v.z) * camRight.z;
    const cy = (pivot.position.x - v.x) * camUp.x + (pivot.position.z - v.z) * camUp.z;
    let dx = 0, dy = 0;
    if (cx + minX < -halfW + margin) dx = -halfW + margin - (cx + minX);
    else if (cx + maxX > halfW - margin) dx = halfW - margin - (cx + maxX);
    if (cy + minY < -halfH + margin) dy = -halfH + margin - (cy + minY);
    else if (cy + maxY > halfH - margin) dy = halfH - margin - (cy + maxY);
    pivot.position.addScaledVector(camRight, dx * weight).addScaledVector(camUp, dy * weight);
    // Orthographic camera looks down from +Y; remain well below its near plane.
    pivot.position.y = Math.min(pivot.position.y, camera.position.y - camera.near - 3);
  }

  // progress u: 0 = in slot, 1 = presented
  function pose(u: number) {
    if (flight && mode === "entering") {
      const t = clamp(u, 0, 1);
      const e = easeOut(t);
      const v = host.view();
      const screenW = v.h * window.innerWidth / Math.max(window.innerHeight, 1);
      const arc = Math.sin(Math.PI * t);
      const curve = arc * (1 - t) * 2.2;
      pivot.position.lerpVectors(slot, centre, e);
      pivot.position.x += flight.lateral.x * Math.min(screenW, v.h) * curve;
      pivot.position.z -= flight.lateral.y * Math.min(screenW, v.h) * curve;
      pivot.position.y += arc * arc * flight.lift;
      pivot.scale.setScalar(1 + (targetScale * userScale - 1) * e);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.22) * (1 - smooth((t - 0.85) / 0.15)));
      return;
    }
    if (flight && mode === "exiting") {
      const t = clamp(1 - u, 0, 1);
      const e = easeInOut(t);
      const v = host.view();
      const screenW = v.h * window.innerWidth / Math.max(window.innerHeight, 1);
      const arc = Math.sin(Math.PI * t);
      pivot.position.lerpVectors(centre, slot, e);
      pivot.position.x += flight.lateral.x * Math.min(screenW, v.h) * arc * arc;
      pivot.position.z -= flight.lateral.y * Math.min(screenW, v.h) * arc * arc;
      pivot.position.y += arc * arc * flight.lift * 0.7;
      pivot.scale.setScalar(targetScale * userScale + (1 - targetScale * userScale) * e);
      sampleFlight(flight, t, pivot.quaternion);
      containFlight(smooth(t / 0.15) * (1 - smooth((t - 0.78) / 0.22)));
      return;
    }
    pivot.position.copy(u < 0.5 ? slot : centre);
    pivot.scale.setScalar(u < 0.5 ? 1 : targetScale * userScale);
    pivot.quaternion.copy(qUser);
  }

  function update(dt: number) {
    if (mode === "wall") return;
    if (mode === "entering") {
      animT += dt;
      const u = clamp(animT / (flight?.duration ?? ENTER_S), 0, 1);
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
      const exitDuration = flight?.duration ?? EXIT_S;
      const u = clamp(animT / exitDuration, 0, 1);
      // lighting and wall return during the second half, when the key faces up again
      const f = clamp((animT - (exitDuration - FADE_S - 0.15)) / FADE_S, 0, 1);
      fade = 1 - f * f * (3 - 2 * f);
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
