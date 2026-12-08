// Homepage intro, shot like a film: a rider on a horse made of light gallops
// in from far away on a diagonal while the camera tracks it, low and on a long
// lens. Seen from a three-quarter angle, the rider draws the reins (the
// tazuna, in gold); the horse collects, plants its hind legs and rears,
// paws, lands and gallops off to the right. What they shed assembles into the
// tagline, and the word for "reins" forms out of the reins themselves, in
// their colour.
//
// The model is a CC0 horse and rider (Quaternius) animated by
// scripts/hero-rig/build_rig.py from how horses move: one baked clip (gallop
// -> collect -> rear -> land -> gallop), empties on the horse's bones marking
// where the tack runs, and a Progress node holding the distance travelled, so
// the horse moves exactly as far as its planted hooves say. Skinning is done
// on the CPU each frame so every particle follows the animation. The ground
// track and the camera are pure functions of time, so the shot is the same at
// any frame rate. Plain three.js, dynamically imported off the critical path.

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { AfterimagePass } from 'three/examples/jsm/postprocessing/AfterimagePass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export interface HorseHeroOptions {
  canvas: HTMLCanvasElement;
  /** Element whose text the particles assemble into before it fades in. Glyphs inside a `[data-rein]` element form from the reins. */
  textEl: HTMLElement;
  modelUrl: string;
  /** Skip the ride and run only the ambient scene (the text is already shown). */
  ambientOnly?: boolean;
  /** Called once the particles have formed the text: show the real text now. */
  onReveal: () => void;
}

export interface HorseHero {
  replay(): void;
  /** Pause rendering while the hero is off screen. */
  setActive(active: boolean): void;
  dispose(): void;
  /** Dev aid: re-run the intro up to `t` seconds (rendering every frame) and freeze there. */
  seek(t: number): void;
}

// ---------------------------------------------------------------------------
// Tuning

const HORSE_HEIGHT = 2.45;
const RIDER_DENSITY = 1.3; // rider particles per unit area, relative to the horse
const APPROACH = 1.6; // seconds of gallop on screen before the rider takes up the reins
/** One stride of the baked gallop (s): 20 frames at 48 fps. The clip starts and ends with one. */
const GALLOP_PERIOD = 20 / 48;
const BANK = 0.012; // lean into turns, per unit of lateral acceleration
/** Heading on the way in and at the stop: a diagonal, 45° off the camera axis, toward screen right. */
const STOP_HEADING = new THREE.Vector3(1, 0, 1).normalize();
/** Radius around the rearing horse that the three-quarter shot keeps in frame. */
const FRAME_RADIUS = 2.45;

/**
 * Camera moves, around the spot where the horse stops. `Psi` is the
 * camera's bearing from there, in degrees from the horse's heading toward its
 * right flank (90 = side on); `Frame` is the radius around the horse kept in
 * shot; the rest are world units. The approach camera stands well off the
 * horse's line, so the horse comes in three-quarter on, never head-on.
 */
const SHOT = {
  farPsi: 85,
  nearPsi: 70,
  pullPsi: 50,
  rearOrbit: 11,
  endPsi: 45,
  farDist: 26,
  nearDist: 18,
  farFrame: 3.6,
  nearFrame: 2.9,
  /** Widest the long lens gets (deg, across the frame's short side): far off, the horse is small and grows as it comes in. */
  minFov: 13,
  farY: 0.45,
  nearY: 0.55,
  rearY: 0.92,
  endY: 1.3,
  lead: 1.6,
  lookIn: 1.15,
  look: 1.62,
  rearLift: 0.45,
  endLook: 1.55,
};

const PALETTE = {
  body: new THREE.Color('#EEE7DC'),
  dark: new THREE.Color('#A39888'),
  light: new THREE.Color('#FFFFFF'),
  hair: new THREE.Color('#FFF3E0'),
  hoof: new THREE.Color('#7A7066'),
  spark: new THREE.Color('#FFFFFF'),
  ember: new THREE.Color('#F2D6B2'),
  dust: new THREE.Color('#867868'),
  text: new THREE.Color('#FFF7EC'),
  textWarm: new THREE.Color('#F1DFC6'),
  floor: new THREE.Color('#4E4237'),
  floorHot: new THREE.Color('#F0D7B6'),
  glow: new THREE.Color('#C98A4B'),
  rider: new THREE.Color('#C8D4E6'),
  riderSkin: new THREE.Color('#E6E0DA'),
  rein: new THREE.Color('#FFA614'),
  reinHot: new THREE.Color('#FFE08A'),
};

// Markers in the baked clip (seconds); they must match what
// scripts/hero-rig/build_rig.py prints.
const CLIP = { pull: 0.833, up: 1.3, peak: 1.72, hold: 2.02, land: 2.4 };

// Times below are "ride time" v: clip time, extended at both ends by
// repeating the clip's first and last gallop strides, so the approach and the
// exit can be as long as the shot needs.

/** Playback rate: the top of the rear hangs in slow motion. */
const clipRate = (v: number) =>
  1 - 0.25 * smooth(CLIP.up + 0.15, CLIP.peak, v) * (1 - smooth(CLIP.hold, CLIP.land - 0.1, v));

/** How hard the reins are drawn: 0 slack .. 1 taut. */
const reinTension = (v: number) =>
  smooth(CLIP.pull - 0.05, CLIP.up, v) * (1 - smooth(CLIP.land - 0.2, CLIP.land + 0.15, v));

// Key light from upper front-left of the three-quarter shot.
const KEY_LIGHT = new THREE.Vector3(-0.55, 0.7, 0.45).normalize();

interface Quality {
  horse: number;
  sparks: number;
  text: number;
  floorStep: number;
  dpr: number;
}

function pickQuality(): Quality {
  const small = window.innerWidth < 768;
  const weak = (navigator.hardwareConcurrency ?? 8) <= 2;
  return small || weak
    ? { horse: 10000, sparks: 3500, text: 3500, floorStep: 0.8, dpr: Math.min(window.devicePixelRatio, 1.5) }
    : { horse: 24000, sparks: 8000, text: 7000, floorStep: 0.5, dpr: Math.min(window.devicePixelRatio, 1.75) };
}

// ---------------------------------------------------------------------------
// Small helpers

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = THREE.MathUtils.lerp;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Smootherstep: zero velocity and acceleration at both ends, for camera moves. */
const ease = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * t * (t * (6 * t - 15) + 10);
};

function pointsMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 1 }, uOpacity: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aAlpha;
      uniform float uScale;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float depth = -mv.z;
        gl_PointSize = clamp(aSize * uScale / depth, 1.0, 48.0);
        vColor = aColor;
        // Fade out right at the lens, and into the haze far away.
        vAlpha = aAlpha * smoothstep(0.6, 2.2, depth) * (1.0 - 0.55 * smoothstep(35.0, 110.0, depth));
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.05, d);
        a *= a * vAlpha * uOpacity;
        if (a < 0.002) discard;
        gl_FragColor = vec4(vColor * a, 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
}

/**
 * Camera-facing strips with a solid core and a soft halo: the tack. Blended as
 * premultiplied alpha, so the core covers the white horse behind it (by
 * `aCover`) instead of washing out to pink, while the halo adds light.
 */
function ribbonMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute float aSide;
      attribute vec3 aColor;
      attribute float aCover;
      varying float vSide;
      varying vec3 vColor;
      varying float vCover;
      void main() {
        vSide = aSide;
        vColor = aColor;
        vCover = aCover;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying float vSide;
      varying vec3 vColor;
      varying float vCover;
      void main() {
        float d = abs(vSide);
        float core = smoothstep(0.4, 0.12, d);
        float halo = 0.3 * exp(-d * d * 4.0) * (1.0 - d * d);
        gl_FragColor = vec4(vColor * (core + halo), core * vCover) * uOpacity;
      }`,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    side: THREE.DoubleSide,
  });
}

function floorMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uScale: { value: 1 },
      uTime: { value: 0 },
      uIntro: { value: 0 },
      uLight: { value: new THREE.Vector3() }, // x, intensity, z
      uColor: { value: PALETTE.floor },
      uHot: { value: PALETTE.floorHot },
    },
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uScale;
      uniform float uTime;
      uniform float uIntro;
      uniform vec3 uLight;
      varying float vAlpha;
      varying float vHeat;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float depth = -mv.z;
        vec2 d = position.xz - vec2(uLight.x, uLight.z);
        float heat = exp(-dot(d, d) * 0.2) * uLight.y;
        float fade = smoothstep(140.0, 28.0, depth) * smoothstep(1.0, 4.0, depth);
        float twinkle = 0.6 + 0.4 * sin(uTime * 1.1 + aSeed * 40.0);
        vAlpha = (0.15 * twinkle + 1.1 * heat) * fade * uIntro;
        vHeat = clamp(heat, 0.0, 1.0);
        gl_PointSize = clamp(0.055 * (1.0 + heat) * uScale / depth, 1.0, 6.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uHot;
      varying float vAlpha;
      varying float vHeat;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d) * vAlpha;
        if (a < 0.002) discard;
        gl_FragColor = vec4(mix(uColor, uHot, vHeat) * a, 1.0);
      }`,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    transparent: true,
  });
}

function backgroundMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uIntro: { value: 0 },
      uHorizon: { value: 0.45 },
      uAspect: { value: 1.7 },
      uGlow: { value: PALETTE.glow },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uIntro;
      uniform float uHorizon;
      uniform float uAspect;
      uniform vec3 uGlow;
      varying vec2 vUv;
      void main() {
        vec3 col = mix(vec3(0.0045, 0.0032, 0.0026), vec3(0.0030, 0.0028, 0.0034), vUv.y);
        float h = vUv.y - uHorizon;
        float band = exp(-h * h / (h > 0.0 ? 0.012 : 0.0025));
        float cx = (vUv.x - 0.5) * uAspect;
        col += uGlow * band * (0.018 + 0.045 * exp(-cx * cx * 0.3));
        float vig = smoothstep(1.3, 0.3, length(vec2((vUv.x - 0.5) * 1.3, (vUv.y - 0.5) * 1.15)));
        col *= mix(0.5, 1.0, vig);
        gl_FragColor = vec4(col * uIntro, 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
}

/** A set of point sprites with per-point colour, size and alpha. */
class PointCloud {
  readonly pos: Float32Array;
  readonly color: Float32Array;
  readonly size: Float32Array;
  readonly alpha: Float32Array;
  readonly geometry = new THREE.BufferGeometry();
  readonly material = pointsMaterial();
  readonly points: THREE.Points;

  constructor(readonly count: number, renderOrder: number) {
    this.pos = new Float32Array(count * 3);
    this.color = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.alpha = new Float32Array(count);
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = renderOrder;
  }

  touch(...names: Array<'position' | 'aColor' | 'aSize' | 'aAlpha'>) {
    for (const n of names) this.geometry.getAttribute(n).needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// The ground track: arc length s (0 = where the horse stops and rears) to
// position and heading, resampled evenly from two Bézier curves.

interface TrackPoint {
  x: number;
  z: number;
  /** Unit heading. */
  hx: number;
  hz: number;
  /** Rotation about +y that turns +x onto the heading. */
  yaw: number;
  /** d(yaw)/ds: positive turns left. */
  turn: number;
}

class Track {
  private static readonly DS = 0.05;
  private readonly start: number;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly yaw: Float32Array;

  constructor(approach: THREE.Curve<THREE.Vector3>, exit: THREE.Curve<THREE.Vector3>) {
    const N = 4000;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= N; i++) pts.push(approach.getPoint(i / N));
    for (let i = 1; i <= N; i++) pts.push(exit.getPoint(i / N));
    const cum = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + pts[i].distanceTo(pts[i - 1]);
    this.start = -cum[N];

    const n = Math.floor(cum[pts.length - 1] / Track.DS) + 1;
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.yaw = new Float32Array(n);
    let j = 1;
    for (let k = 0; k < n; k++) {
      const d = k * Track.DS;
      while (j < pts.length - 1 && cum[j] < d) j++;
      const f = (d - cum[j - 1]) / (cum[j] - cum[j - 1] || 1);
      this.px[k] = lerp(pts[j - 1].x, pts[j].x, f);
      this.pz[k] = lerp(pts[j - 1].z, pts[j].z, f);
    }
    let prev = 0;
    for (let k = 0; k < n; k++) {
      const a = Math.max(0, k - 1);
      const b = Math.min(n - 1, k + 1);
      let y = Math.atan2(-(this.pz[b] - this.pz[a]), this.px[b] - this.px[a]);
      if (k > 0) y = prev + (((y - prev + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
      this.yaw[k] = prev = y;
    }
  }

  at(s: number, out: TrackPoint) {
    const n = this.px.length;
    const f = (s - this.start) / Track.DS;
    const k = Math.min(n - 2, Math.max(0, Math.floor(f)));
    const t = f - k;
    const yaw = lerp(this.yaw[k], this.yaw[k + 1], clamp01(t));
    out.yaw = yaw;
    out.hx = Math.cos(yaw);
    out.hz = -Math.sin(yaw);
    out.turn = f <= 0 || f >= n - 1 ? 0 : (this.yaw[k + 1] - this.yaw[k]) / Track.DS;
    // Past either end the track carries on straight.
    const e = f < 0 ? f * Track.DS : f > n - 1 ? (f - (n - 1)) * Track.DS : 0;
    const base = f < 0 ? 0 : f > n - 1 ? n - 1 : -1;
    if (base >= 0) {
      out.x = this.px[base] + out.hx * e;
      out.z = this.pz[base] + out.hz * e;
    } else {
      out.x = lerp(this.px[k], this.px[k + 1], t);
      out.z = lerp(this.pz[k], this.pz[k + 1], t);
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// The rig: CPU-skinned horse and rider. In its holder's frame the horse
// stands on y = 0, centred on the origin and facing +x; the holder carries it
// along the track. The clip is driven by time (setClipTime), not by a clock.

interface SkinPart {
  bindPos: Float32Array;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  index: ArrayLike<number>;
  offset: number;
  count: number;
  material: string;
  skeleton: number;
  rider: boolean;
}

interface SkeletonData {
  bones: THREE.Bone[];
  inverses: THREE.Matrix4[];
  mats: Float32Array;
}

/** glTF node names lose their dots in three.js, and repeats get a `_n` suffix. */
const baseName = (name: string) => name.replace(/_\d+$/, '');

class HorseRig {
  readonly holder = new THREE.Group();
  readonly root = new THREE.Group();
  readonly parts: SkinPart[] = [];
  /** Skinned world-space positions of every vertex of every part. */
  readonly world: Float32Array;
  readonly duration: number;
  /** Hoof bones: LF, RF, LH, RH. */
  readonly hooves: THREE.Bone[];
  private readonly mixer: THREE.AnimationMixer;
  private readonly progressTrack: THREE.Interpolant;
  private readonly skeletons: SkeletonData[] = [];
  private readonly tmp = new THREE.Matrix4();

  constructor(readonly gltf: GLTF) {
    this.holder.add(this.root);
    this.root.add(gltf.scene);
    const meshes: THREE.SkinnedMesh[] = [];
    gltf.scene.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o as THREE.SkinnedMesh);
    });
    if (meshes.length === 0) throw new Error('model has no skinned mesh');

    const v = new THREE.Vector3();
    const si = new THREE.Vector4();
    const sw = new THREE.Vector4();
    const skeletonOf = new Map<THREE.Skeleton, number>();
    let offset = 0;
    for (const mesh of meshes) {
      let skeleton = skeletonOf.get(mesh.skeleton);
      if (skeleton === undefined) {
        skeleton = this.skeletons.length;
        skeletonOf.set(mesh.skeleton, skeleton);
        const { bones, boneInverses } = mesh.skeleton;
        this.skeletons.push({ bones, inverses: boneInverses, mats: new Float32Array(bones.length * 16) });
      }
      // The horse is the skeleton with a tail; anything else is the rider.
      const rider = !mesh.skeleton.bones.some((b) => baseName(b.name) === 'Tail1');
      const g = mesh.geometry;
      const p = g.getAttribute('position');
      const idx = g.getAttribute('skinIndex') as THREE.BufferAttribute;
      const wt = g.getAttribute('skinWeight') as THREE.BufferAttribute;
      const count = p.count;
      const bindPos = new Float32Array(count * 3);
      const skinIndex = new Uint16Array(count * 4);
      const skinWeight = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(mesh.bindMatrix).toArray(bindPos, i * 3);
        si.fromBufferAttribute(idx, i).toArray(skinIndex, i * 4);
        sw.fromBufferAttribute(wt, i).toArray(skinWeight, i * 4);
      }
      const index = g.index ? g.index.array : Uint32Array.from({ length: count }, (_, i) => i);
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material).name;
      this.parts.push({ bindPos, skinIndex, skinWeight, index, offset, count, material, skeleton, rider });
      offset += count;
      mesh.visible = false;
    }
    this.world = new Float32Array(offset * 3);

    // One clip per armature, all the same length; they play in lockstep.
    this.mixer = new THREE.AnimationMixer(gltf.scene);
    if (gltf.animations.length === 0) throw new Error('model has no animation');
    for (const clip of gltf.animations) {
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
    }
    this.duration = Math.max(...gltf.animations.map((a) => a.duration));
    const progress = gltf.animations.flatMap((a) => a.tracks).find((t) => t.name === 'Progress.position');
    if (!progress) throw new Error('model has no Progress track');
    this.progressTrack = new THREE.LinearInterpolant(progress.times, progress.values, 3, new Float32Array(3));
    this.normalize();
    this.hooves = ['FFL', 'FFR', 'FFBL', 'FFBR'].map((n) => this.bone(n, false));
  }

  /** Distance travelled by clip time `c`, in world units: the clip itself runs in place. */
  progress(c: number) {
    const values = this.progressTrack.evaluate(Math.min(Math.max(c, 0), this.duration)) as ArrayLike<number>;
    return values[2] * this.root.scale.x;
  }

  /** A bone of the horse (`rider` false) or of the rider, by its glTF name sans dots. */
  bone(name: string, rider: boolean) {
    const part = this.parts.find((p) => p.rider === rider);
    const bone = part && this.skeletons[part.skeleton].bones.find((b) => baseName(b.name) === name);
    if (!bone) throw new Error(`bone ${name} not found`);
    return bone;
  }

  /** Face +x, scale the horse to HORSE_HEIGHT, stand on y = 0, centred on x = z = 0. */
  private normalize() {
    this.setClipTime(0);
    const h = this.bone('Head', false).getWorldPosition(new THREE.Vector3());
    const t = this.bone('Tail1', false).getWorldPosition(new THREE.Vector3());
    this.root.rotation.y = Math.atan2(h.z - t.z, h.x - t.x);
    this.refresh();
    const b = this.horseBounds();
    this.root.scale.multiplyScalar(HORSE_HEIGHT / (b.max.y - b.min.y));
    this.refresh();
    const b2 = this.horseBounds();
    this.root.position.set(-(b2.min.x + b2.max.x) / 2, -b2.min.y, -(b2.min.z + b2.max.z) / 2);
    this.refresh();
  }

  private horseBounds() {
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const part of this.parts) {
      if (part.rider) continue;
      for (let i = part.offset; i < part.offset + part.count; i++) box.expandByPoint(v.fromArray(this.world, i * 3));
    }
    return box;
  }

  /** Stand the horse at (x, z), turned by `yaw` and leaning by `bank` (radians, + = to its right). */
  place(x: number, z: number, yaw: number, bank: number) {
    this.holder.position.set(x, 0, z);
    this.holder.rotation.set(bank, yaw, 0, 'YXZ');
  }

  /** Pose everything at clip time `c` and re-skin. */
  setClipTime(c: number) {
    this.mixer.setTime(Math.min(c, this.duration - 1e-4));
    this.refresh();
  }

  private refresh() {
    this.holder.updateMatrixWorld(true);
    for (const s of this.skeletons) {
      for (let b = 0; b < s.bones.length; b++) {
        this.tmp.multiplyMatrices(s.bones[b].matrixWorld, s.inverses[b]).toArray(s.mats, b * 16);
      }
    }
    const out = this.world;
    for (const part of this.parts) {
      const { bindPos, skinIndex, skinWeight, offset, count } = part;
      const bm = this.skeletons[part.skeleton].mats;
      for (let v = 0; v < count; v++) {
        const px = bindPos[v * 3];
        const py = bindPos[v * 3 + 1];
        const pz = bindPos[v * 3 + 2];
        let x = 0;
        let y = 0;
        let z = 0;
        for (let k = 0; k < 4; k++) {
          const w = skinWeight[v * 4 + k];
          if (w === 0) continue;
          const o = skinIndex[v * 4 + k] * 16;
          x += w * (bm[o] * px + bm[o + 4] * py + bm[o + 8] * pz + bm[o + 12]);
          y += w * (bm[o + 1] * px + bm[o + 5] * py + bm[o + 9] * pz + bm[o + 13]);
          z += w * (bm[o + 2] * px + bm[o + 6] * py + bm[o + 10] * pz + bm[o + 14]);
        }
        const g = (offset + v) * 3;
        out[g] = x;
        out[g + 1] = y;
        out[g + 2] = z;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Horse and rider made of particles sampled across the mesh surface.

enum Kind {
  Body,
  Dark,
  Light,
  Hair,
  Hoof,
  Rider,
  RiderSkin,
}

function kindOf(material: string, rider: boolean): Kind | null {
  if (material.startsWith('Eye')) return null;
  if (rider) return material === 'Skin' ? Kind.RiderSkin : Kind.Rider;
  if (material === 'Hair') return Kind.Hair;
  if (material === 'Hooves') return Kind.Hoof;
  if (material === 'Main_Dark' || material === 'Muzzle') return Kind.Dark;
  if (material === 'Main_Light') return Kind.Light;
  return Kind.Body;
}

class HorseParticles {
  readonly cloud: PointCloud;
  private readonly tri: Uint32Array; // triangle id per particle
  private readonly bary: Float32Array;
  private readonly base: Float32Array; // base colour per particle
  private readonly jitter: Float32Array; // dir xyz + phase
  private readonly triVerts: Uint32Array; // 3 global vertex ids per triangle
  private readonly triNormals: Float32Array;

  constructor(private readonly rig: HorseRig, count: number, rand: () => number) {
    this.cloud = new PointCloud(count, 2);

    // Triangle list with area-weighted CDF.
    const verts: number[] = [];
    const kinds: Kind[] = [];
    const cdf: number[] = [];
    let total = 0;
    const W = rig.world;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (const part of rig.parts) {
      const kind = kindOf(part.material, part.rider);
      if (kind === null) continue;
      const density = part.rider ? RIDER_DENSITY : 1;
      for (let t = 0; t + 2 < part.index.length; t += 3) {
        const ia = part.offset + part.index[t];
        const ib = part.offset + part.index[t + 1];
        const ic = part.offset + part.index[t + 2];
        a.fromArray(W, ia * 3);
        b.fromArray(W, ib * 3).sub(a);
        c.fromArray(W, ic * 3).sub(a);
        const area = b.cross(c).length() * 0.5 * density;
        if (area <= 0) continue;
        total += area;
        verts.push(ia, ib, ic);
        kinds.push(kind);
        cdf.push(total);
      }
    }
    this.triVerts = Uint32Array.from(verts);
    this.triNormals = new Float32Array(kinds.length * 3);

    this.tri = new Uint32Array(count);
    this.bary = new Float32Array(count * 3);
    this.base = new Float32Array(count * 3);
    this.jitter = new Float32Array(count * 4);
    const col = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const r = rand() * total;
      let lo = 0;
      let hi = cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      this.tri[i] = lo;
      const r1 = Math.sqrt(rand());
      const r2 = rand();
      this.bary[i * 3] = 1 - r1;
      this.bary[i * 3 + 1] = r1 * (1 - r2);
      this.bary[i * 3 + 2] = r1 * r2;

      const kind = kinds[lo];
      const sparkle = rand() < 0.04;
      switch (kind) {
        case Kind.Hair:
          col.copy(PALETTE.hair);
          break;
        case Kind.Hoof:
          col.copy(PALETTE.hoof);
          break;
        case Kind.Dark:
          col.copy(PALETTE.dark);
          break;
        case Kind.Light:
          col.copy(PALETTE.light);
          break;
        case Kind.Rider:
          col.copy(PALETTE.rider).lerp(PALETTE.light, rand() * 0.2);
          break;
        case Kind.RiderSkin:
          col.copy(PALETTE.riderSkin);
          break;
        default:
          col.copy(PALETTE.body).lerp(PALETTE.light, rand() * 0.35);
      }
      if (sparkle) col.copy(PALETTE.spark);
      col.multiplyScalar(0.75 + rand() * 0.5);
      col.toArray(this.base, i * 3);

      const hair = kind === Kind.Hair;
      const rider = kind === Kind.Rider || kind === Kind.RiderSkin;
      this.cloud.size[i] = (sparkle ? 0.045 : 0.024) * (0.7 + rand() * 0.6) * (hair ? 1.2 : 1);
      this.cloud.alpha[i] = sparkle ? 0.9 : (rider ? 0.34 : 0.3) + rand() * 0.3;
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2 * rand() - 1);
      const amp = (hair ? 0.05 : 0.012) * (0.5 + rand());
      this.jitter[i * 4] = Math.sin(phi) * Math.cos(theta) * amp;
      this.jitter[i * 4 + 1] = Math.cos(phi) * amp;
      this.jitter[i * 4 + 2] = Math.sin(phi) * Math.sin(theta) * amp;
      this.jitter[i * 4 + 3] = rand() * Math.PI * 2;
    }
    this.cloud.touch('aSize', 'aAlpha');
  }

  /** Copy one particle's current world position into `out`. */
  sample(i: number, out: THREE.Vector3) {
    const p = this.cloud.pos;
    return out.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  }

  /** Place every particle on the skinned surface and shade it (key + rim light, `view` = unit vector toward the camera). */
  write(time: number, view: THREE.Vector3) {
    const W = this.rig.world;
    const tv = this.triVerts;
    const tn = this.triNormals;
    for (let t = 0; t < tn.length / 3; t++) {
      const a = tv[t * 3] * 3;
      const b = tv[t * 3 + 1] * 3;
      const c = tv[t * 3 + 2] * 3;
      const ux = W[b] - W[a];
      const uy = W[b + 1] - W[a + 1];
      const uz = W[b + 2] - W[a + 2];
      const vx = W[c] - W[a];
      const vy = W[c + 1] - W[a + 1];
      const vz = W[c + 2] - W[a + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      tn[t * 3] = nx;
      tn[t * 3 + 1] = ny;
      tn[t * 3 + 2] = nz;
    }

    const { pos, color } = this.cloud;
    const bary = this.bary;
    const jit = this.jitter;
    const base = this.base;
    const lx = KEY_LIGHT.x;
    const ly = KEY_LIGHT.y;
    const lz = KEY_LIGHT.z;
    const { x: ex, y: ey, z: ez } = view;
    for (let i = 0; i < this.tri.length; i++) {
      const t = this.tri[i];
      const a = tv[t * 3] * 3;
      const b = tv[t * 3 + 1] * 3;
      const c = tv[t * 3 + 2] * 3;
      const u = bary[i * 3];
      const v = bary[i * 3 + 1];
      const w = bary[i * 3 + 2];
      const s = Math.sin(time * 9 + jit[i * 4 + 3]);
      pos[i * 3] = W[a] * u + W[b] * v + W[c] * w + jit[i * 4] * s;
      pos[i * 3 + 1] = W[a + 1] * u + W[b + 1] * v + W[c + 1] * w + jit[i * 4 + 1] * s;
      pos[i * 3 + 2] = W[a + 2] * u + W[b + 2] * v + W[c + 2] * w + jit[i * 4 + 2] * s;

      const nx = tn[t * 3];
      const ny = tn[t * 3 + 1];
      const nz = tn[t * 3 + 2];
      const ndl = Math.abs(nx * lx + ny * ly + nz * lz);
      const facing = Math.abs(nx * ex + ny * ey + nz * ez);
      const rim = (1 - facing) * (1 - facing);
      const light = 0.16 + 0.5 * ndl + 0.95 * rim;
      color[i * 3] = base[i * 3] * light;
      color[i * 3 + 1] = base[i * 3 + 1] * light;
      color[i * 3 + 2] = base[i * 3 + 2] * light;
    }
    this.cloud.touch('position', 'aColor');
  }
}

// ---------------------------------------------------------------------------
// The tack (tazuna): reins, bridle and saddle, drawn as gold ribbons of
// light through the anchors baked onto the horse's bones. The reins run from
// the bit to the rider's hands and carry the story, so they burn brightest.

enum TackKind {
  Rein,
  Bridle,
  Saddle,
}

const TACK_HALF_WIDTH: Record<TackKind, number> = {
  [TackKind.Rein]: 0.15,
  [TackKind.Bridle]: 0.08,
  [TackKind.Saddle]: 0.045,
};
const BRIDLE = new Set(['Noseband', 'Crown', 'Brow', 'CheekL', 'CheekR']);
const TACK_SUBDIV = 6;
const REIN_SAMPLES = 28;

interface TackLine {
  nodes: THREE.Object3D[];
  closed: boolean;
  kind: TackKind;
  /** First sample and sample count. */
  from: number;
  count: number;
}

/** Catmull–Rom through `src` (xyz triples) into `out`; returns the point count. */
function densify(src: Float32Array, n: number, closed: boolean, out: Float32Array) {
  let m = 0;
  const segs = closed ? n : n - 1;
  const at = (i: number, k: number) => {
    const j = closed ? (i + n) % n : Math.min(n - 1, Math.max(0, i));
    return src[j * 3 + k];
  };
  for (let s = 0; s < segs; s++) {
    for (let q = 0; q < TACK_SUBDIV; q++) {
      const t = q / TACK_SUBDIV;
      const t2 = t * t;
      const t3 = t2 * t;
      for (let k = 0; k < 3; k++) {
        const p0 = at(s - 1, k);
        const p1 = at(s, k);
        const p2 = at(s + 1, k);
        const p3 = at(s + 2, k);
        out[m * 3 + k] =
          0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (3 * p1 - p0 - 3 * p2 + p3) * t3);
      }
      m++;
    }
  }
  const last = closed ? 0 : n - 1;
  for (let k = 0; k < 3; k++) out[m * 3 + k] = src[last * 3 + k];
  return m + 1;
}

class Tack {
  readonly mesh: THREE.Mesh;
  readonly material = ribbonMaterial();
  private readonly geometry = new THREE.BufferGeometry();
  private readonly lines: TackLine[] = [];
  private readonly pos: Float32Array;
  private readonly color: Float32Array;
  private readonly cover: Float32Array;
  private readonly ctrl: Float32Array;
  private readonly dense: Float32Array;
  /** Every rein sample of the last frame, for the text to form from. */
  private readonly reinPts: Float32Array;
  private reinCount = 0;
  private readonly v = new THREE.Vector3();
  private readonly col = new THREE.Color();

  constructor(rig: HorseRig) {
    const groups = new Map<string, { closed: boolean; nodes: [number, THREE.Object3D][] }>();
    const single = new Map<string, THREE.Object3D>();
    rig.gltf.scene.traverse((o) => {
      const m = /^Tack_(Loop|Path)_([A-Za-z]+)_(\d+)$/.exec(o.name);
      if (m) {
        const g = groups.get(m[2]) ?? { closed: m[1] === 'Loop', nodes: [] };
        g.nodes.push([Number(m[3]), o]);
        groups.set(m[2], g);
      } else if (/^Tack_(Bit|Stirrup)_[LR]$/.test(o.name)) {
        single.set(o.name, o);
      }
    });
    const need = (name: string) => {
      const o = single.get(name);
      if (!o) throw new Error(`tack anchor ${name} not found`);
      return o;
    };
    const specs: Omit<TackLine, 'from' | 'count'>[] = [];
    for (const s of ['L', 'R']) {
      specs.push({ nodes: [need(`Tack_Bit_${s}`), rig.bone(`MiddleHand${s}`, true)], closed: false, kind: TackKind.Rein });
    }
    for (const [name, g] of groups) {
      g.nodes.sort((a, b) => a[0] - b[0]);
      const kind = BRIDLE.has(name) ? TackKind.Bridle : TackKind.Saddle;
      specs.push({ nodes: g.nodes.map((n) => n[1]), closed: g.closed, kind });
    }
    for (const s of ['L', 'R']) {
      specs.push({ nodes: [need(`Tack_Stirrup_${s}`), rig.bone(`Foot${s}`, true)], closed: false, kind: TackKind.Saddle });
    }

    let from = 0;
    let maxCount = 0;
    for (const s of specs) {
      const n = s.nodes.length;
      const count = n === 2 ? (s.kind === TackKind.Rein ? REIN_SAMPLES : 10) : (s.closed ? n : n - 1) * TACK_SUBDIV + 1;
      this.lines.push({ ...s, from, count });
      from += count;
      maxCount = Math.max(maxCount, count, n);
    }
    this.ctrl = new Float32Array(maxCount * 3);
    this.dense = new Float32Array(maxCount * 3);
    this.reinPts = new Float32Array(REIN_SAMPLES * 2 * 3);

    // Two vertices per sample, one either side of the line.
    this.pos = new Float32Array(from * 2 * 3);
    this.color = new Float32Array(from * 2 * 3);
    this.cover = new Float32Array(from * 2);
    const side = new Float32Array(from * 2);
    const index: number[] = [];
    for (const line of this.lines) {
      for (let q = 0; q < line.count; q++) {
        side[(line.from + q) * 2] = -1;
        side[(line.from + q) * 2 + 1] = 1;
        if (q === line.count - 1) continue;
        const a = (line.from + q) * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aCover', new THREE.BufferAttribute(this.cover, 1).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    this.geometry.setIndex(index);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }

  /** A point on the reins as of the last frame; `u` in [0, 1). */
  reinPoint(out: THREE.Vector3, u: number) {
    const i = Math.min(this.reinCount - 1, Math.floor(u * this.reinCount));
    return out.fromArray(this.reinPts, i * 3);
  }

  /** `cam` is the camera position, `centre` the middle of the horse's body. */
  write(time: number, v: number, cam: THREE.Vector3, centre: THREE.Vector3) {
    const { pos, color, dense, ctrl, col } = this;
    const tension = reinTension(v);
    // The pull: a pulse of light runs down the reins from the hands to the bit.
    const pulse = (v - CLIP.pull + 0.05) / 0.32;
    const engage = 0.35 * tension + 0.65 * smooth(CLIP.pull, CLIP.up, v) * (1 - smooth(CLIP.up, CLIP.peak + 0.3, v));
    this.reinCount = 0;

    for (const line of this.lines) {
      const n = line.nodes.length;
      const m = line.count;
      const rein = line.kind === TackKind.Rein;
      for (let k = 0; k < n; k++) line.nodes[k].getWorldPosition(this.v).toArray(ctrl, k * 3);
      if (n === 2) {
        // Two-point lines hang: slack reins sag, taut ones run straight.
        const sag = rein ? (0.17 - 0.16 * tension) * (1 + 0.15 * Math.sin(time * 14)) : 0.015;
        for (let q = 0; q < m; q++) {
          const t = q / (m - 1);
          for (let k = 0; k < 3; k++) dense[q * 3 + k] = ctrl[k] + (ctrl[3 + k] - ctrl[k]) * t;
          dense[q * 3 + 1] -= sag * 4 * t * (1 - t);
        }
      } else {
        densify(ctrl, n, line.closed, dense);
      }

      // Which side faces the camera: loops against their own middle, the
      // reins and stirrup leathers against the horse's.
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let q = 0; q < m; q++) {
        cx += dense[q * 3];
        cy += dense[q * 3 + 1];
        cz += dense[q * 3 + 2];
      }
      cx /= m;
      cy /= m;
      cz /= m;
      let lineNear = 1;
      if (n === 2) {
        const vx = cam.x - centre.x;
        const vz = cam.z - centre.z;
        const vl = Math.hypot(vx, vz) || 1;
        lineNear = smooth(-0.25, 0.12, ((cx - centre.x) * vx + (cz - centre.z) * vz) / vl);
      }

      for (let q = 0; q < m; q++) {
        const k3 = q * 3;
        const px = dense[k3];
        const py = dense[k3 + 1];
        const pz = dense[k3 + 2];
        const a = q > 0 ? q - 1 : line.closed ? m - 2 : 0;
        const b = q < m - 1 ? q + 1 : line.closed ? 1 : m - 1;
        const tx = dense[b * 3] - dense[a * 3];
        const ty = dense[b * 3 + 1] - dense[a * 3 + 1];
        const tz = dense[b * 3 + 2] - dense[a * 3 + 2];
        const ox = cam.x - px;
        const oy = cam.y - py;
        const oz = cam.z - pz;
        let sx = ty * oz - tz * oy;
        let sy = tz * ox - tx * oz;
        let sz = tx * oy - ty * ox;
        const sl = Math.hypot(sx, sy, sz) || 1;
        const half = TACK_HALF_WIDTH[line.kind] / sl;
        sx *= half;
        sy *= half;
        sz *= half;
        const o = (line.from + q) * 6;
        pos[o] = px - sx;
        pos[o + 1] = py - sy;
        pos[o + 2] = pz - sz;
        pos[o + 3] = px + sx;
        pos[o + 4] = py + sy;
        pos[o + 5] = pz + sz;

        let near = lineNear;
        if (n > 2) {
          const ol = Math.hypot(ox, oy, oz) || 1;
          near = smooth(-0.06, 0.04, ((px - cx) * ox + (py - cy) * oy + (pz - cz) * oz) / ol);
        }
        const f = q / (m - 1);
        let glow: number;
        let hot: number;
        if (rein) {
          // f = 0 at the bit, 1 at the hand.
          const front = 1 - pulse;
          const p = pulse > 0 && pulse < 1.4 ? Math.exp(-((f - front) ** 2) / 0.012) : 0;
          const flow = tension * (0.5 + 0.5 * Math.sin(6.28 * (f * 4 + time * 2.2)));
          glow = 0.8 + 0.4 * tension + 0.25 * flow + 0.8 * p;
          hot = Math.min(1, 0.6 * p);
          this.reinPts[this.reinCount * 3] = px;
          this.reinPts[this.reinCount * 3 + 1] = py;
          this.reinPts[this.reinCount * 3 + 2] = pz;
          this.reinCount++;
        } else {
          const shimmer = 0.85 + 0.15 * Math.sin(6.28 * (f * 3 - time * 0.5));
          glow = (line.kind === TackKind.Bridle ? 0.6 : 0.2) * shimmer * (1 + 0.8 * engage);
          hot = 0.15 * engage;
        }
        col.copy(PALETTE.rein).lerp(PALETTE.reinHot, hot).multiplyScalar(glow * (0.3 + 0.7 * near));
        col.toArray(color, o);
        col.toArray(color, o + 3);
        // Only what's in front of the horse covers it.
        const cover = (rein ? 0.92 : line.kind === TackKind.Bridle ? 0.55 : 0.2) * near;
        this.cover[(line.from + q) * 2] = cover;
        this.cover[(line.from + q) * 2 + 1] = cover;
      }
    }
    this.geometry.getAttribute('position').needsUpdate = true;
    this.geometry.getAttribute('aColor').needsUpdate = true;
    this.geometry.getAttribute('aCover').needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Embers, dust and ambient motes in one ring-buffer pool.

class Sparks {
  readonly cloud: PointCloud;
  private readonly vel: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly baseAlpha: Float32Array;
  private readonly gravity: Float32Array;
  private next = 0;

  constructor(count: number) {
    this.cloud = new PointCloud(count, 1);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count);
    this.baseAlpha = new Float32Array(count);
    this.gravity = new Float32Array(count);
  }

  emit(
    p: THREE.Vector3,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    color: THREE.Color,
    alpha: number,
    gravity: number,
  ) {
    const i = this.next;
    this.next = (this.next + 1) % this.cloud.count;
    const { pos, size: sz, color: col } = this.cloud;
    pos[i * 3] = p.x;
    pos[i * 3 + 1] = p.y;
    pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.baseAlpha[i] = alpha;
    this.gravity[i] = gravity;
    sz[i] = size;
    col[i * 3] = color.r;
    col[i * 3 + 1] = color.g;
    col[i * 3 + 2] = color.b;
  }

  update(dt: number, time: number) {
    const { pos, alpha } = this.cloud;
    const drag = Math.exp(-dt * 1.6);
    for (let i = 0; i < this.cloud.count; i++) {
      if (this.life[i] <= 0) {
        alpha[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const k = i * 3;
      this.vel[k] = this.vel[k] * drag + Math.sin(pos[k + 1] * 2.1 + time * 1.7 + i) * 0.35 * dt;
      this.vel[k + 1] = this.vel[k + 1] * drag + this.gravity[i] * dt;
      this.vel[k + 2] *= drag;
      pos[k] += this.vel[k] * dt;
      pos[k + 1] += this.vel[k + 1] * dt;
      pos[k + 2] += this.vel[k + 2] * dt;
      if (pos[k + 1] < 0) {
        pos[k + 1] = 0;
        this.vel[k + 1] *= -0.2;
      }
      const f = Math.max(this.life[i], 0) / this.maxLife[i];
      alpha[i] = this.baseAlpha[i] * Math.pow(f, 0.8) * smooth(0, 0.12, this.maxLife[i] - this.life[i]);
    }
    this.cloud.touch('position', 'aAlpha', 'aColor', 'aSize');
  }

  clear() {
    this.life.fill(0);
    this.cloud.alpha.fill(0);
    this.cloud.touch('aAlpha');
  }
}

// ---------------------------------------------------------------------------
// The swarm that peels off the horse (and the reins) and settles into the tagline.

interface Timeline {
  /** Ride time at which the horse has left the frame. */
  exitV: number;
  peelStart: number;
  peelEnd: number;
  settle: number;
  reveal: number;
  fadeEnd: number;
}

/** Where a released particle starts: on the reins (`rein`) or on the horse. False once there is nothing to peel from. */
type Source = (out: THREE.Vector3, rein: boolean) => boolean;

class TextSwarm {
  readonly cloud: PointCloud;
  private readonly vel: Float32Array;
  private readonly target: Float32Array;
  private readonly release: Float32Array;
  private readonly live: Uint8Array;
  private readonly rein: Uint8Array;
  private readonly seed: Float32Array;
  private readonly baseAlpha: Float32Array;
  private active = 0;

  constructor(count: number) {
    this.cloud = new PointCloud(count, 4);
    this.vel = new Float32Array(count * 3);
    this.target = new Float32Array(count * 3);
    this.release = new Float32Array(count);
    this.live = new Uint8Array(count);
    this.rein = new Uint8Array(count);
    this.seed = new Float32Array(count);
    this.baseAlpha = new Float32Array(count);
  }

  get hasTargets() {
    return this.active > 0;
  }

  /** `points` are world positions (xyz), `rein` flags the ones in the reins' word; `size` is the world size of one particle. */
  setTargets(points: Float32Array, rein: Uint8Array, size: number, rand: () => number) {
    const n = this.cloud.count;
    const m = points.length / 3;
    this.active = m === 0 ? 0 : n;
    const col = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const j = m === 0 ? 0 : i < m ? i : Math.floor(rand() * m);
      const jitter = i < m ? 0 : size * 0.35;
      this.target[i * 3] = points[j * 3] + (rand() - 0.5) * jitter;
      this.target[i * 3 + 1] = points[j * 3 + 1] + (rand() - 0.5) * jitter;
      this.target[i * 3 + 2] = points[j * 3 + 2];
      this.rein[i] = m === 0 ? 0 : rein[j];
      this.seed[i] = rand();
      this.cloud.size[i] = size * (0.8 + rand() * 0.6);
      if (this.rein[i]) col.copy(PALETTE.rein).lerp(PALETTE.reinHot, rand() * 0.35).multiplyScalar(1.2 + rand() * 0.5);
      else col.copy(PALETTE.text).lerp(PALETTE.textWarm, rand() * 0.6).multiplyScalar(1.1 + rand() * 0.5);
      col.toArray(this.cloud.color, i * 3);
      this.baseAlpha[i] = 0.6 + rand() * 0.4;
    }
    this.cloud.touch('aSize', 'aColor');
  }

  /** Release order sweeps across the line so the words form in reading order. */
  reset(tl: Timeline, rand: () => number, along: THREE.Vector3) {
    let lo = Infinity;
    let hi = -Infinity;
    const key = (i: number) =>
      this.target[i * 3] * along.x + this.target[i * 3 + 1] * along.y + this.target[i * 3 + 2] * along.z;
    for (let i = 0; i < this.active; i++) {
      lo = Math.min(lo, key(i));
      hi = Math.max(hi, key(i));
    }
    const span = Math.max(hi - lo, 1e-3);
    for (let i = 0; i < this.cloud.count; i++) {
      const order = (key(i) - lo) / span;
      this.release[i] = tl.peelStart + (tl.peelEnd - tl.peelStart) * (order * 0.75 + rand() * 0.25);
    }
    this.live.fill(0);
    this.cloud.alpha.fill(0);
    this.cloud.touch('aAlpha');
  }

  /** `dir` is the horse's heading and `speed` its ground speed: shed particles carry some of it. */
  update(dt: number, time: number, tl: Timeline, source: Source, dir: THREE.Vector3, speed: number) {
    const { pos, alpha } = this.cloud;
    const p = new THREE.Vector3();
    const fadeOut = 1 - smooth(tl.reveal, tl.fadeEnd, time);
    for (let i = 0; i < this.active; i++) {
      const k = i * 3;
      const s = this.seed[i];
      if (!this.live[i]) {
        if (time < this.release[i] || !source(p, this.rein[i] === 1)) {
          alpha[i] = 0;
          continue;
        }
        this.live[i] = 1;
        pos[k] = p.x;
        pos[k + 1] = p.y;
        pos[k + 2] = p.z;
        const carry = speed * (0.2 + s * 0.35);
        const side = (s - 0.5) * 1.5;
        this.vel[k] = dir.x * carry - dir.z * side;
        this.vel[k + 1] = 0.6 + s * 2.2;
        this.vel[k + 2] = dir.z * carry + dir.x * side;
      }

      const tx = this.target[k];
      const ty = this.target[k + 1];
      const tz = this.target[k + 2];
      const prog = smooth(this.release[i], tl.settle, time);
      const kSpring = 3 + 45 * prog * prog;
      const damp = 2 * Math.sqrt(kSpring) * 0.8;
      const swirl = 6 * (1 - prog);
      const ph = s * 6.28;
      const ax =
        kSpring * (tx - pos[k]) - damp * this.vel[k] + Math.sin(pos[k + 1] * 1.9 + time * 3 + ph) * swirl;
      const ay =
        kSpring * (ty - pos[k + 1]) - damp * this.vel[k + 1] + Math.cos(pos[k] * 1.4 + time * 2.6 + ph) * swirl;
      const az = kSpring * (tz - pos[k + 2]) - damp * this.vel[k + 2];
      this.vel[k] += ax * dt;
      this.vel[k + 1] += ay * dt;
      this.vel[k + 2] += az * dt;
      pos[k] += this.vel[k] * dt;
      pos[k + 1] += this.vel[k + 1] * dt;
      pos[k + 2] += this.vel[k + 2] * dt;

      if (time > tl.settle) {
        // Pin to the glyph so the handover to the real text is crisp, then
        // let the particles lift away as the text fades in.
        const pin = 1 - Math.exp(-dt * 18);
        pos[k] += (tx - pos[k]) * pin;
        pos[k + 1] += (ty - pos[k + 1]) * pin;
        pos[k + 2] += (tz - pos[k + 2]) * pin;
        if (time > tl.reveal) {
          const lift = (time - tl.reveal) * (0.15 + s * 0.35);
          pos[k + 1] = ty + lift * lift;
          pos[k] = tx + Math.sin(ph + time) * lift * 0.3;
        }
      }

      const fadeIn = smooth(this.release[i], this.release[i] + 0.35, time);
      const twinkle = 0.8 + 0.2 * Math.sin(time * 11 + ph);
      alpha[i] = this.baseAlpha[i] * fadeIn * fadeOut * twinkle;
    }
    this.cloud.touch('position', 'aAlpha');
  }
}

// ---------------------------------------------------------------------------
// Turn the DOM text into target points (CSS px relative to `host`), flagging
// the ones inside a [data-rein] element.

function sampleText(el: HTMLElement, host: DOMRect, budget: number, rand: () => number) {
  const style = getComputedStyle(el);
  const fontSize = parseFloat(style.fontSize) || 48;
  const font = `${style.fontStyle} ${style.fontWeight} ${fontSize}px ${style.fontFamily}`;
  const scale = Math.min(1, 1400 / Math.max(host.width, 1));
  const cw = Math.max(1, Math.ceil(host.width * scale));
  const ch = Math.max(1, Math.ceil(host.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { points: new Float32Array(0), rein: new Uint8Array(0), step: 1 };
  ctx.scale(scale, scale);
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';

  // Glyphs are drawn where the browser laid them out: white, or red for the reins' word.
  const range = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    ctx.fillStyle = node.parentElement?.closest('[data-rein]') ? '#f00' : '#fff';
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const pair = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length;
      const ch = pair ? text.slice(i, i + 2) : text[i];
      range.setStart(node, i);
      range.setEnd(node, i + ch.length);
      if (pair) i++;
      if (!ch.trim()) continue;
      const r = range.getBoundingClientRect();
      if (r.width === 0) continue;
      const m = ctx.measureText(ch);
      const asc = m.fontBoundingBoxAscent || fontSize * 0.8;
      const desc = m.fontBoundingBoxDescent || fontSize * 0.2;
      const baseline = r.top - host.top + (r.height - (asc + desc)) / 2 + asc;
      ctx.fillText(ch, r.left - host.left, baseline);
    }
  }

  const step = Math.max(1, (fontSize / 42) * scale);
  const data = ctx.getImageData(0, 0, cw, ch).data;
  const found: number[] = [];
  const flags: number[] = [];
  for (let y = 0; y < ch; y += step) {
    for (let x = 0; x < cw; x += step) {
      const px = Math.min(cw - 1, Math.round(x + (rand() - 0.5) * step));
      const py = Math.min(ch - 1, Math.round(y + (rand() - 0.5) * step));
      const o = (py * cw + px) * 4;
      if (data[o + 3] > 140) {
        found.push(px / scale, py / scale);
        flags.push(data[o + 1] < 128 ? 1 : 0);
      }
    }
  }
  // Random subset within budget (Fisher–Yates).
  const n = flags.length;
  const take = Math.min(n, budget);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rand() * (n - i));
    [found[i * 2], found[j * 2]] = [found[j * 2], found[i * 2]];
    [found[i * 2 + 1], found[j * 2 + 1]] = [found[j * 2 + 1], found[i * 2 + 1]];
    [flags[i], flags[j]] = [flags[j], flags[i]];
  }
  return {
    points: Float32Array.from(found.slice(0, take * 2)),
    rein: Uint8Array.from(flags.slice(0, take)),
    step: step / scale,
  };
}

// ---------------------------------------------------------------------------

interface Pose {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

const newPose = (): Pose => ({ pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 30 });

export async function createHorseHero(opts: HorseHeroOptions): Promise<HorseHero> {
  const { canvas, textEl } = opts;
  const quality = pickQuality();
  const gltf = await new GLTFLoader().loadAsync(opts.modelUrl);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(quality.dpr);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 400);

  // Background gradient.
  const bgMat = backgroundMaterial();
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat);
  bg.frustumCulled = false;
  bg.renderOrder = -10;
  scene.add(bg);

  // Floor: a field of faint points that lights up under the horse, out to the horizon.
  const floorMat = floorMaterial();
  const floorGeo = new THREE.BufferGeometry();
  {
    const rand = mulberry32(7);
    const pts: number[] = [];
    const seeds: number[] = [];
    const s = quality.floorStep;
    for (let z = -125; z <= 36; z += s * (1 + Math.max(0, -z - 6) / 22)) {
      const sx = s * (1 + Math.max(0, -z - 6) / 50);
      for (let x = -50; x <= 50; x += sx) {
        pts.push(x + (rand() - 0.5) * sx, 0, z + (rand() - 0.5) * s * (1 + Math.max(0, -z - 6) / 22));
        seeds.push(rand());
      }
    }
    floorGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    floorGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 1));
  }
  const floor = new THREE.Points(floorGeo, floorMat);
  floor.frustumCulled = false;
  scene.add(floor);

  let rand = mulberry32(1);
  const rig = new HorseRig(gltf);
  const horse = new HorseParticles(rig, quality.horse, rand);
  const tack = new Tack(rig);
  const sparks = new Sparks(quality.sparks);
  const swarm = new TextSwarm(quality.text);
  scene.add(sparks.cloud.points, horse.cloud.points, swarm.cloud.points);
  // The tack is drawn after the trails and the bloom, which would bleed the
  // white horse back over the reins; the ribbons carry their own glow.
  const tackScene = new THREE.Scene();
  tackScene.add(tack.mesh);
  const clouds = [horse.cloud, sparks.cloud, swarm.cloud];

  // The ground track: in from the far distance on a straight diagonal, 45°
  // off the camera axis, to the stop; out again toward screen right, past the
  // camera.
  const stop = new THREE.Vector3();
  const track = new Track(
    new THREE.LineCurve3(stop.clone().addScaledVector(STOP_HEADING, -140), stop),
    new THREE.CubicBezierCurve3(
      stop,
      stop.clone().addScaledVector(STOP_HEADING, 6),
      new THREE.Vector3(11, 0, 8),
      new THREE.Vector3(36, 0, 12),
    ),
  );
  // The visual middle of the rear sits back over the hind legs.
  const pivot = stop.clone().addScaledVector(STOP_HEADING, -0.45);

  // Ride time v -> distance along the track (from the clip's Progress, so
  // the hooves stay planted) and scene time, tabulated.
  const dur = rig.duration;
  const P = GALLOP_PERIOD;
  const speedIn = (rig.progress(P) - rig.progress(0)) / P;
  const speedOut = (rig.progress(dur) - rig.progress(dur - P)) / P;
  const ride = (v: number) =>
    v < 0 ? rig.progress(0) + speedIn * v : v > dur ? rig.progress(dur) + speedOut * (v - dur) : rig.progress(v);
  /** Clip time to pose at ride time v: past either end the steady first or last stride repeats. */
  const poseTime = (v: number) => (v < 0 ? ((v % P) + P) % P : v > dur ? dur - P + ((v - dur) % P) : v);
  const runSpeed = (v: number) => (ride(v + 0.01) - ride(v - 0.01)) / 0.02;
  const atStop = ride(CLIP.peak); // standing still here through the rear
  const V_START = CLIP.pull - APPROACH;
  const V_END = dur + 4;
  const DC = 1 / 240;
  const steps = Math.ceil((V_END - V_START) / DC) + 1;
  const sTable = new Float32Array(steps);
  const tTable = new Float32Array(steps);
  for (let k = 0; k < steps; k++) {
    sTable[k] = ride(V_START + k * DC) - atStop;
    if (k > 0) tTable[k] = tTable[k - 1] + DC / clipRate(V_START + (k - 1) * DC);
  }
  const interp = (table: Float32Array, v: number) => {
    const f = Math.min(steps - 1.001, Math.max(0, (v - V_START) / DC));
    const k = Math.floor(f);
    return table[k] + (table[k + 1] - table[k]) * (f - k);
  };
  const sAt = (v: number) => interp(sTable, v);
  const tAt = (v: number) => interp(tTable, v);
  const vAt = (t: number) => {
    if (t <= 0) return V_START;
    if (t >= tTable[steps - 1]) return V_END;
    let lo = 0;
    let hi = steps - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (tTable[mid] <= t) lo = mid;
      else hi = mid;
    }
    return V_START + (lo + (t - tTable[lo]) / (tTable[hi] - tTable[lo])) * DC;
  };
  /** Scene times of the clip's beats. */
  const K = { pull: tAt(CLIP.pull), up: tAt(CLIP.up), peak: tAt(CLIP.peak), hold: tAt(CLIP.hold), land: tAt(CLIP.land) };

  // ---- camera -------------------------------------------------------------
  // One continuous move. Low and on a long lens, standing well off the
  // horse's line, the camera picks the horse up far away and pans with it as
  // it comes in on its diagonal, dollying alongside and widening as it nears.
  // When the rider takes up the reins it swings in to a low three-quarter
  // shot for the rear, drifting round it, glances after the horse as it
  // gallops off, then rises onto the title.
  const fit = { fov: 30, dist: 10, aspect: 1 };
  const tp: TrackPoint = { x: 0, z: 0, hx: 1, hz: 0, yaw: 0, turn: 0 };
  const deg = THREE.MathUtils.degToRad;
  const side = new THREE.Vector3(-STOP_HEADING.z, 0, STOP_HEADING.x); // the horse's right
  /** Vertical fov that keeps a sphere of radius r at distance d in frame, but no narrower than SHOT.minFov. */
  const minHalf = Math.tan(deg(SHOT.minFov / 2));
  const fovFor = (r: number, d: number) =>
    2 * THREE.MathUtils.radToDeg(Math.atan(Math.max(r / d, minHalf) / Math.min(1, fit.aspect)));

  const poseAt = (t: number, out: Pose) => {
    track.at(sAt(vAt(t)), tp);
    const near = ease(0, K.pull, t);
    const wIn = ease(K.pull - 0.6, K.up + 0.3, t);
    const wOut = ease(K.land + 0.3, K.land + 1.5, t);
    const settle = ease(K.pull - 0.4, K.up + 0.1, t);
    const rear = smooth(K.up, K.peak, t) * (1 - smooth(K.hold, K.land, t));
    const orbit = ease(K.up - 0.2, K.land + 0.4, t);
    const psi = deg(
      lerp(lerp(lerp(SHOT.farPsi, SHOT.nearPsi, near), SHOT.pullPsi, wIn) - SHOT.rearOrbit * orbit, SHOT.endPsi, wOut),
    );
    const dist = lerp(
      lerp(lerp(SHOT.farDist, SHOT.nearDist, near), fit.dist * (1 - 0.05 * rear), wIn),
      fit.dist * 1.1,
      wOut,
    );
    const dx = STOP_HEADING.x * Math.cos(psi) + side.x * Math.sin(psi);
    const dz = STOP_HEADING.z * Math.cos(psi) + side.z * Math.sin(psi);
    const y = lerp(lerp(lerp(SHOT.farY, SHOT.nearY, near), SHOT.rearY, wIn), SHOT.endY, wOut);
    out.pos.set(pivot.x + dx * dist, y, pivot.z + dz * dist);

    // Look: a little ahead of the galloping horse, then hold on the rear,
    // glance after it as it gallops off, then the title.
    const lead = SHOT.lead * (1 - settle);
    const glance = smooth(K.land, K.land + 0.45, t) * (1 - ease(K.land + 0.45, K.land + 1.4, t));
    const lx = lerp(lerp(tp.x + STOP_HEADING.x * lead, pivot.x + (tp.x - pivot.x) * 0.22 * glance, settle), 0, wOut);
    const lz = lerp(lerp(tp.z + STOP_HEADING.z * lead, pivot.z + (tp.z - pivot.z) * 0.22 * glance, settle), 0, wOut);
    const ly = lerp(lerp(SHOT.lookIn, SHOT.look + SHOT.rearLift * rear, wIn), SHOT.endLook, wOut);
    out.look.set(lx, ly, lz);
    const r = lerp(lerp(SHOT.farFrame, SHOT.nearFrame, near), FRAME_RADIUS * (1 + 0.06 * rear), wIn);
    out.fov = lerp(fovFor(r, out.pos.distanceTo(out.look)), fit.fov, wOut);
    return out;
  };
  const endPose = () => poseAt(1e4, newPose());

  const applyPose = (cam: THREE.PerspectiveCamera, p: Pose) => {
    cam.position.copy(p.pos);
    cam.lookAt(p.look);
    cam.fov = p.fov;
    cam.aspect = fit.aspect;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  };

  // Post: trails -> bloom -> tack on top -> tone map.
  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(quality.dpr);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new AfterimagePass(0.4));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.65, 0.5, 0.22));
  const tackPass = new RenderPass(tackScene, camera);
  tackPass.clear = false;
  composer.addPass(tackPass);
  composer.addPass(new OutputPass());

  // ---- layout -------------------------------------------------------------
  let width = 1;
  let height = 1;
  const tl: Timeline = { exitV: 0, peelStart: 0, peelEnd: 0, settle: 0, reveal: 0, fadeEnd: 0 };
  const probe = new THREE.PerspectiveCamera();
  const frustum = new THREE.Frustum();
  const projScreen = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  const pose = newPose();

  const layout = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    renderer.setSize(width, height, false);
    composer.setSize(width, height);

    // Portrait screens get a taller lens; either way the rearing horse fits.
    const aspect = width / height;
    fit.aspect = aspect;
    fit.fov = aspect < 1 ? lerp(40, 32, clamp01((aspect - 0.5) / 0.5)) : 30;
    const half = deg(fit.fov / 2);
    const halfMin = Math.min(half, Math.atan(Math.tan(half) * aspect));
    fit.dist = FRAME_RADIUS / Math.sin(halfMin);

    // When has the horse left the frame after the bolt?
    tl.exitV = V_END;
    for (let v = CLIP.land; v < V_END; v += 0.01) {
      applyPose(probe, poseAt(tAt(v), pose));
      projScreen.multiplyMatrices(probe.projectionMatrix, probe.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreen);
      track.at(sAt(v), tp);
      sphere.center.set(tp.x, 1.3, tp.z);
      sphere.radius = 2.2;
      if (!frustum.intersectsSphere(sphere)) {
        tl.exitV = v;
        break;
      }
    }
    // The tagline forms from what they shed as they go (the reins' word from
    // the reins, as the rider lets them out); everything is released while
    // the horse is still in frame.
    tl.peelStart = tAt(CLIP.land - 0.15);
    tl.peelEnd = Math.max(tl.peelStart + 0.35, tAt(tl.exitV) - 0.08);
    tl.settle = Math.max(tl.peelEnd + 1.15, K.land + 1.6);
    tl.reveal = tl.settle + 0.1;
    tl.fadeEnd = tl.reveal + 1.6;
  };

  /** The title sits on a plane through the final look point, facing the final camera. */
  const computeTargets = () => {
    const host = canvas.getBoundingClientRect();
    const { points, rein, step } = sampleText(textEl, host, quality.text, rand);
    const end = endPose();
    applyPose(probe, end);
    const fwd = probe.getWorldDirection(new THREE.Vector3());
    const depth = end.look.clone().sub(end.pos).dot(fwd);
    const world = new Float32Array(points.length * 1.5);
    const ray = new THREE.Vector3();
    for (let i = 0; i < points.length / 2; i++) {
      ray
        .set((points[i * 2] / host.width) * 2 - 1, -((points[i * 2 + 1] / host.height) * 2 - 1), 0.5)
        .unproject(probe)
        .sub(probe.position)
        .normalize();
      const s = depth / ray.dot(fwd);
      world[i * 3] = probe.position.x + ray.x * s;
      world[i * 3 + 1] = probe.position.y + ray.y * s;
      world[i * 3 + 2] = probe.position.z + ray.z * s;
    }
    const worldPerPx = (2 * depth * Math.tan(deg(end.fov / 2))) / height;
    swarm.setTargets(world, rein, step * 1.7 * worldPerPx, rand);
    readingDir.set(1, 0, 0).applyQuaternion(probe.quaternion);
  };
  const readingDir = new THREE.Vector3(1, 0, 0);

  // ---- simulation ---------------------------------------------------------
  let time = 0;
  let revealed = false;
  let ambientOnly = !!opts.ambientOnly;
  const tmp = new THREE.Vector3();
  const centre = new THREE.Vector3();
  const view = new THREE.Vector3();
  const heading = new THREE.Vector3();
  const horizon = new THREE.Vector3();
  const hoofDown = [true, true, true, true];

  const restart = () => {
    rand = mulberry32(1);
    time = 0;
    revealed = false;
    hoofDown.fill(true);
    sparks.clear();
    computeTargets();
    swarm.reset(tl, rand, readingDir);
  };

  const source: Source = (out, rein) => {
    if (rein) tack.reinPoint(out, rand());
    else horse.sample(Math.floor(rand() * quality.horse), out);
    return true;
  };

  const step = (dt: number) => {
    time += dt;
    const intro = smooth(0, 0.9, time);
    bgMat.uniforms.uIntro.value = intro;
    floorMat.uniforms.uIntro.value = intro;
    floorMat.uniforms.uTime.value = time;

    const v = vAt(time);
    const running = !ambientOnly && v < tl.exitV;
    applyPose(camera, poseAt(ambientOnly ? 1e4 : time, pose));
    const pxScale = (height * quality.dpr) / (2 * Math.tan(deg(camera.fov / 2)));
    for (const c of clouds) c.material.uniforms.uScale.value = pxScale;
    floorMat.uniforms.uScale.value = pxScale;
    // Keep the horizon glow on the horizon as the camera tilts.
    camera.getWorldDirection(horizon);
    horizon.set(horizon.x, 0, horizon.z).normalize().multiplyScalar(300).add(camera.position).setY(0).project(camera);
    bgMat.uniforms.uHorizon.value = (horizon.y + 1) / 2;

    horse.cloud.points.visible = running;
    tack.mesh.visible = running;
    const light = floorMat.uniforms.uLight.value as THREE.Vector3;
    const speed = runSpeed(v);
    track.at(sAt(v), tp);
    heading.set(tp.hx, 0, tp.hz);

    if (running) {
      const appear = smooth(0.05, 0.8, time);
      horse.cloud.material.uniforms.uOpacity.value = appear;
      tack.material.uniforms.uOpacity.value = appear;
      const bank = Math.max(-0.2, Math.min(0.2, -tp.turn * speed * speed * BANK));
      rig.place(tp.x, tp.z, tp.yaw, bank);
      rig.setClipTime(poseTime(v));
      centre.set(tp.x, 1.3, tp.z);
      view.subVectors(camera.position, centre).normalize();
      horse.write(time, view);
      tack.write(time, v, camera.position, centre);
      // The ground flares where the front hooves come down.
      const landing = smooth(CLIP.land - 0.12, CLIP.land, v) * (1 - smooth(CLIP.land, CLIP.land + 0.6, v));
      light.set(tp.x + tp.hx * 0.3, 1 + 1.6 * landing, tp.z + tp.hz * 0.3);

      // Embers stream off the body and hang in the air behind it.
      const lx = -tp.hz;
      const lz = tp.hx;
      const embers = Math.round(dt * (quality.horse > 10000 ? 1100 : 500) * appear);
      for (let i = 0; i < embers; i++) {
        horse.sample(Math.floor(rand() * quality.horse), tmp);
        const back = -0.6 - rand() * 2.2 * (0.3 + speed / speedIn);
        const across = (rand() - 0.5) * 0.6;
        sparks.emit(
          tmp,
          tp.hx * back + lx * across,
          0.15 + rand() * 0.7,
          tp.hz * back + lz * across,
          0.5 + rand() * 1.1,
          0.02 + rand() * 0.035,
          rand() < 0.15 ? PALETTE.spark : PALETTE.ember,
          0.55 + rand() * 0.45,
          0.25,
        );
      }
      // Gold sparks shaken off the reins while they're drawn tight.
      const tension = reinTension(v);
      for (let i = 0; i < Math.round(dt * 320 * tension); i++) {
        tack.reinPoint(tmp, rand());
        sparks.emit(tmp, (rand() - 0.5) * 0.8, 0.3 + rand() * 0.9, (rand() - 0.5) * 0.8, 0.4 + rand() * 0.6, 0.025 + rand() * 0.03, PALETTE.rein, 0.9, 0.1);
      }
      // Dust where the hooves strike: a puff as each one comes down (a burst
      // where the hinds dig in for the rear, thrown forward by the horse's
      // momentum, and where the forehand lands), clods flung back as it pushes off.
      const dig = smooth(CLIP.up - 0.14, CLIP.up - 0.08, v) * (1 - smooth(CLIP.up + 0.06, CLIP.up + 0.12, v));
      const burst = Math.max(landing, dig);
      for (let h = 0; h < 4; h++) {
        rig.hooves[h].getWorldPosition(tmp);
        const was = hoofDown[h];
        const down = tmp.y < HORSE_HEIGHT * (was ? 0.065 : 0.04);
        hoofDown[h] = down;
        if (down === was) continue;
        if (down) {
          const n = Math.round(8 + speed * 0.5 + 26 * burst);
          const thrown = speed * 0.08 + 1.6 * dig;
          for (let i = 0; i < n; i++) {
            const a = rand() * Math.PI * 2;
            const r = 0.35 + rand() * (1 + 1.6 * burst);
            sparks.emit(
              tmp,
              Math.cos(a) * r + tp.hx * thrown,
              0.25 + rand() * (0.7 + 1.2 * burst),
              Math.sin(a) * r + tp.hz * thrown,
              0.6 + rand() * 0.7,
              0.05 + rand() * 0.07,
              PALETTE.dust,
              0.35 + rand() * 0.25,
              -2.5,
            );
          }
        } else {
          const n = Math.round(3 + speed * 0.6);
          for (let i = 0; i < n; i++) {
            const kick = 0.8 + rand() * (1 + speed * 0.2);
            const across = (rand() - 0.5) * 1.2;
            sparks.emit(
              tmp,
              -tp.hx * kick + lx * across,
              1 + rand() * 2.2,
              -tp.hz * kick + lz * across,
              0.45 + rand() * 0.45,
              0.035 + rand() * 0.04,
              rand() < 0.3 ? PALETTE.ember : PALETTE.dust,
              0.45 + rand() * 0.3,
              -9,
            );
          }
        }
      }
    } else {
      light.y *= Math.exp(-dt * 2.5);
    }

    // Ambient motes rising from the field around the stop.
    if (rand() < dt * 30) {
      tmp.set((rand() - 0.5) * 16, rand() * 0.4, -rand() * 10 + 1.5);
      sparks.emit(tmp, (rand() - 0.5) * 0.2, 0.12 + rand() * 0.25, 0, 3 + rand() * 3, 0.025 + rand() * 0.03, PALETTE.ember, 0.35, 0.02);
    }
    sparks.update(dt, time);

    if (!ambientOnly && swarm.hasTargets && time < tl.fadeEnd + 0.1) {
      swarm.update(dt, time, tl, (out, rein) => running && source(out, rein), heading, speed);
    }

    if (!ambientOnly && !revealed && time >= tl.reveal) {
      revealed = true;
      opts.onReveal();
    }
  };

  // ---- loop ---------------------------------------------------------------
  let raf = 0;
  let last = performance.now();
  let active = true;
  let frozen = false;

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    if (!active || frozen) {
      last = now;
      return;
    }
    const elapsed = (now - last) / 1000;
    // Once the intro is over, ~30 fps is plenty for the ambient field.
    if (time > tl.fadeEnd + 1 && elapsed < 1 / 32) return;
    last = now;
    step(Math.min(elapsed, 1 / 24));
    composer.render();
  };

  const ro = new ResizeObserver(() => {
    layout();
    if (revealed || ambientOnly) return;
    computeTargets();
    if (time < tl.peelStart) swarm.reset(tl, rand, readingDir);
  });

  layout();
  restart();
  ro.observe(canvas);
  raf = requestAnimationFrame(frame);

  return {
    replay() {
      ambientOnly = false;
      frozen = false;
      restart();
    },
    setActive(value) {
      active = value;
    },
    seek(t) {
      ambientOnly = false;
      restart();
      frozen = true;
      const dt = 1 / 60;
      while (time + dt <= t) {
        step(dt);
        composer.render();
      }
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      horse.cloud.dispose();
      tack.dispose();
      sparks.cloud.dispose();
      swarm.cloud.dispose();
      floorGeo.dispose();
      floorMat.dispose();
      bg.geometry.dispose();
      bgMat.dispose();
      composer.dispose();
      renderer.dispose();
    },
  };
}
