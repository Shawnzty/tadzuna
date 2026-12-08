"""Builds apps/web/public/models/horse-rider.glb for the homepage hero.

Quaternius' horse ridden by Quaternius' man, in one clip per armature:
gallop in -> the rider takes up the reins, the horse brakes in one stride,
plants its hind legs and rears straight from the gallop -> lands -> departs,
accelerating from a canter back into the gallop.
Empties named Tack_* ride on the horse's bones (horseScene.ts draws the
bridle, saddle and reins through them), and an empty named Progress carries
the distance the horse has travelled.

The horse is animated from how horses move, not from the model's game loop:

- Footfalls: a transverse gallop on the right lead (LH, RH, LF, RF, then one
  suspension); after the rear, a canter (LH, RH+LF, RF) that opens out into
  the gallop. Stride frequency times stride length is the ground speed, so
  legs and speed always agree.
- Every stance hoof stays put on the ground while the body passes over it:
  the clip is in place, and Progress says how far the ground has moved. The
  legs reach their hooves by analytic IK: two bones in front, the trunk
  sliding in its shoulder sling so the stance leg stays straight; three
  behind, stifle and hock flexing together like the reciprocal apparatus.
- The trunk dips as each pair of legs takes the load, so it rises and falls
  twice a stride and rocks nose-up/nose-down; the neck nods against it and
  the tail trails the croup. The rider rides in a light seat, sits deep for
  the halt and leans with the horse in the rear.

    blender -b --factory-startup -P build_rig.py -- <horse.glb> <man.glb> <out.glb> [--sheet <dir>]

--sheet also renders Workbench contact sheets into <dir>.
CLIP and GALLOP_PERIOD in horseScene.ts must match what this prints at the end.
"""
import bpy, bmesh, sys, os, math, bisect
from mathutils import Matrix, Vector, Quaternion
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
HORSE_GLB, MAN_GLB, OUT_GLB = argv[0], argv[1], argv[2]
SHEET = argv[argv.index('--sheet') + 1] if '--sheet' in argv else None

FPS = 48
X = Vector((1, 0, 0))  # the horse's left; it faces -Y, up is +Z
RIDER_SCALE = 0.8
COPYRIGHT = ('Horse and Man by Quaternius (CC0 1.0), via poly.pizza; '
             'posed, animated and rigged with tack anchors for Tadzuna')


def clamp01(x):
    return min(1.0, max(0.0, x))


def lerp(a, b, w):
    return a + (b - a) * w


def smooth(a, b, t):
    if b == a:
        return 1.0 if t >= b else 0.0
    x = clamp01((t - a) / (b - a))
    return x * x * (3 - 2 * x)


def ease(a, b, t):
    """Smootherstep."""
    x = clamp01((t - a) / (b - a))
    return x * x * x * (x * (6 * x - 15) + 10)


def ease_out(a, b, t):
    x = clamp01((t - a) / (b - a))
    return 1 - (1 - x) ** 3


def ease_in(a, b, t):
    x = clamp01((t - a) / (b - a))
    return x ** 2.2


# ---- gaits -------------------------------------------------------------------
# Phase offsets (where in the stride each hoof lands) and duty factors (the
# share of the stride it stays down), from gait diagrams of the transverse
# gallop and the canter, right lead. `reach` is where a hoof sits under the
# body at mid-stance (fetlock, forward of the origin), `lift` how high the
# fetlock swings, `psi` how far the fetlock sinks under full load (deg).
LEGS = ('LH', 'RH', 'LF', 'RF')
GALLOP = dict(f=2.4, stride=8.4,
              off=dict(LH=0.00, RH=0.12, LF=0.36, RF=0.50),
              duty=dict(LH=0.22, RH=0.22, LF=0.19, RF=0.19),
              reach=dict(F=1.45, H=-1.7), lift=dict(F=0.78, H=0.5),
              hip=-0.06, withers=-0.05, load=dict(F=0.03, H=0.1), psi=42)
CANTER = dict(f=1.85, stride=2.8,
              off=dict(LH=0.00, RH=0.24, LF=0.29, RF=0.50),
              duty=dict(LH=0.40, RH=0.40, LF=0.37, RF=0.37),
              reach=dict(F=1.4, H=-1.45), lift=dict(F=0.82, H=0.42),
              hip=-0.15, withers=0.03, load=dict(F=0.03, H=0.1), psi=28)
P = 1 / GALLOP['f']  # one gallop stride (s)


def mix(g):
    def m(k):
        a, b = GALLOP[k], CANTER[k]
        return {q: lerp(a[q], b[q], g) for q in a} if isinstance(a, dict) else lerp(a, b, g)
    return {k: m(k) for k in GALLOP}


# ---- timeline (seconds) --------------------------------------------------------
T_PULL = 2 * P          # rider takes up the reins; the horse brakes through one last stride
PLANT_PHASE = 3.0       # stride phase at which the hind legs plant for the rear (LH lands)
PITCH = 46              # degrees at the top of the rear
DT = 1 / 960
T0 = -6 * P             # pre-roll, so everything is in its steady state at t = 0


def integrate(t0, phi0, gfun, stop):
    ts, ph = [t0], [phi0]
    t, phi = t0, phi0
    while not stop(t, phi):
        phi += mix(gfun(t))['f'] * DT
        t += DT
        ts.append(t)
        ph.append(phi)
    return ts, ph


ts1, ph1 = integrate(T0, -6.0, lambda t: 0.0, lambda t, phi: phi >= PLANT_PHASE + 0.5)
T_PLANT = ts1[bisect.bisect_left(ph1, PLANT_PHASE)]
T_UP0 = T_PLANT + 0.05      # forehand leaves the ground
T_PEAK = T_UP0 + 0.42       # top of the rear
T_HOLD = T_PEAK + 0.3       # hangs there, striking out with the forelegs
T_LAND = T_HOLD + 0.38      # left fore touches down
T_GO = T_LAND + 0.05        # right fore down; the departure gallop starts
DEPART = 1.15               # canter -> gallop
GO_PHASE = 0.5              # canter phase at T_GO: RF lands, RH and LF are down, LH about to lift


def g_out(t):
    return 1 - ease(T_GO, T_GO + DEPART, t)


ts2, ph2 = integrate(T_GO, GO_PHASE, g_out, lambda t, phi: t > T_GO + DEPART + 0.05)
END_PHASE = math.ceil(ph2[-1]) + 1  # one more steady stride after the gallop is back
ts2, ph2 = integrate(T_GO, GO_PHASE, g_out, lambda t, phi: phi >= END_PHASE + 2.5)
T_END = ts2[bisect.bisect_left(ph2, END_PHASE)]
T_EXT = T_END + 2 * P   # post-roll
N = int(round(T_END * FPS)) + 1
TIMES = [i / FPS for i in range(N)]


def phase_at(ts, ph, t):
    i = min(len(ts) - 2, max(0, bisect.bisect_left(ts, t) - 1))
    w = (t - ts[i]) / (ts[i + 1] - ts[i])
    return lerp(ph[i], ph[i + 1], clamp01(w))


def gait_at(t):
    """Blended gait parameters and the gait blend itself (0 gallop .. 1 canter)."""
    g = 0.0 if t < T_GO else g_out(t)
    return mix(g), g


# Ground speed: stride length x frequency, braking hard through the last
# stride into the plant, zero through the rear, building again from the
# landing.
def speed(t):
    gm, _ = gait_at(t)
    if t < T_LAND - 0.05:
        return gm['stride'] * gm['f'] * (1 - smooth(T_PULL, T_PLANT + 0.18, t))
    g0 = mix(g_out(T_GO))
    v = gm['stride'] * gm['f'] if t >= T_GO else g0['stride'] * g0['f']
    return v * smooth(T_LAND - 0.05, T_GO + 0.35, t)


D_T = [T0]
D_D = [0.0]
while D_T[-1] < T_EXT + 0.1:
    t = D_T[-1]
    D_D.append(D_D[-1] + speed(t + DT / 2) * DT)
    D_T.append(t + DT)
_d0 = D_D[bisect.bisect_left(D_T, 0.0)]
D_D = [d - _d0 for d in D_D]


def dist(t):
    i = min(len(D_T) - 2, max(0, int((t - T0) / DT)))
    return lerp(D_D[i], D_D[i + 1], (t - D_T[i]) / DT)


# ---- footfalls -----------------------------------------------------------------
class Win:
    """One hoof on the ground from `on` to `off`, planted `W` along the track (fetlock)."""
    def __init__(self, on, off, W):
        self.on, self.off, self.W = on, off, W


def generate(ts, ph, gfun, t_from, t_to):
    """Stance windows per leg while the phase runs; windows already open at t_from get on=None."""
    out = {l: [] for l in LEGS}
    for l in LEGS:
        cur = None
        for k in range(len(ts)):
            t = ts[k]
            if t < t_from or t > t_to:
                continue
            gm = mix(gfun(t))
            p = (ph[k] - gm['off'][l]) % 1.0
            down = p < gm['duty'][l]
            if down and cur is None:
                cur = {'on': None if t <= t_from + 1e-9 else t, 'mid': None, 'p': p}
            if cur is not None and down and cur['mid'] is None and p >= gm['duty'][l] / 2:
                cur['mid'] = t
            if cur is not None and not down:
                cur['off'] = t
                out[l].append(cur)
                cur = None
        if cur is not None:
            cur['off'] = None
            out[l].append(cur)
    return out


def reach(leg, t):
    gm, _ = gait_at(t)
    return gm['reach'][leg[1]]


def planted_at(c, leg):
    t = c['mid'] if c['mid'] is not None else (c['on'] if c['on'] is not None else c['off'])
    return dist(t) + reach(leg, t)


gen1 = generate(ts1, ph1, lambda t: 0.0, T0, T_PLANT - 1e-6)
gen2 = generate(ts2, ph2, g_out, T_GO, T_EXT)
D_REAR = dist(T_PLANT + 0.5)
WINS = {}
for l in LEGS:
    ws = [Win(c['on'], c['off'], planted_at(c, l)) for c in gen1[l] if c['on'] is not None and c['off'] is not None]
    second = [c for c in gen2[l] if c['off'] is not None]
    if l in ('LH', 'RH'):
        # Hinds step well under the body and stay there through the rear.
        on = T_PLANT + (0.0 if l == 'LH' else 0.04)
        plant = Win(on, None, D_REAR - (1.22 if l == 'LH' else 1.16))
        if second and second[0]['on'] is None:  # still down when the departure starts
            plant.off = second.pop(0)['off']
        else:
            plant.off = T_GO + 0.02
        ws.append(plant)
    else:
        if l == 'LF':
            land = Win(T_LAND, None, D_REAR + 1.62)
            land.off = second.pop(0)['off'] if second and second[0]['on'] is None else T_GO + 0.15
            ws.append(land)
        elif second and second[0]['on'] is None:
            c = second.pop(0)
            ws.append(Win(T_GO, c['off'], D_REAR + 1.5))
    ws += [Win(c['on'], c['off'], planted_at(c, l)) for c in second]
    ws.sort(key=lambda w: w.on)
    WINS[l] = ws

# Sanity: windows of a leg must not overlap.
for l in LEGS:
    for a, b in zip(WINS[l], WINS[l][1:]):
        assert a.off < b.on, (l, a.on, a.off, b.on, b.off)


def find(leg, t):
    """(window containing t, None) or (window before, window after)."""
    ws = WINS[leg]
    i = bisect.bisect_right([w.on for w in ws], t) - 1
    if i >= 0 and t < ws[i].off:
        return ws[i], None
    return (ws[i] if i >= 0 else None), (ws[i + 1] if i + 1 < len(ws) else None)


def load_at(leg, t):
    """How much a hoof is bearing weight: a sine hump over short stances, a plateau over long ones."""
    w, nxt = find(leg, t)
    if nxt is not None or w is None:
        return 0.0
    L = w.off - w.on
    if L < 0.45:
        return math.sin(math.pi * clamp01((t - w.on) / L)) ** 1.5
    return smooth(w.on, w.on + 0.12, t) * (1 - smooth(w.off - 0.12, w.off, t))


def gaussian(vals, sigma):
    r = int(math.ceil(3 * sigma))
    ker = [math.exp(-0.5 * (i / sigma) ** 2) for i in range(-r, r + 1)]
    out = []
    for i in range(len(vals)):
        s = ws = 0.0
        for k, kv in enumerate(ker):
            j = min(len(vals) - 1, max(0, i + k - r))
            s += vals[j] * kv
            ws += kv
        out.append(s / ws)
    return out


STRIDE_FRAMES = int(round(P * FPS))  # the first and last strides of the clip are steady gallop


def gaussian_loop(vals, sigma):
    """Gaussian over per-frame values, continued periodically past both ends of the clip."""
    pad = int(math.ceil(3 * sigma)) + 1
    n, q = len(vals), STRIDE_FRAMES
    ext = [vals[q - pad + k] for k in range(pad)] + vals + [vals[n - q + k] for k in range(pad)]
    return gaussian(ext, sigma)[pad:pad + n]


# Signals on a fine grid over the whole extended timeline, smoothed.
SIG_DT = 1 / 240
SIG_T = [T0 + i * SIG_DT for i in range(int((T_EXT - T0) / SIG_DT) + 2)]


def sig(fn, sigma):
    return gaussian([fn(t) for t in SIG_T], sigma / SIG_DT)


def at(series, t):
    f = (t - T0) / SIG_DT
    i = min(len(series) - 2, max(0, int(f)))
    return lerp(series[i], series[i + 1], f - i)


LOAD_F = sig(lambda t: load_at('LF', t) + load_at('RF', t), 0.028)
LOAD_H = sig(lambda t: load_at('LH', t) + load_at('RH', t), 0.028)


def rear_amount(t):
    """0 -> 1 (top of the rear) -> 0, with a small settle while hanging."""
    if t < T_UP0:
        return 0.0
    if t < T_PEAK:
        return ease_out(T_UP0, T_PEAK, t)
    if t < T_HOLD:
        return 1.0 - 0.05 * math.sin(math.pi * (t - T_PEAK) / (T_HOLD - T_PEAK))
    return 1.0 - ease_in(T_HOLD, T_LAND, t)


# ---- scene -------------------------------------------------------------------
def import_glb(path):
    before = set(bpy.data.objects)
    # TEMPERANCE gives the bones real tails, which the IK and the rotations need.
    bpy.ops.import_scene.gltf(filepath=path, bone_heuristic='TEMPERANCE', merge_vertices=True)
    new = [o for o in bpy.data.objects if o not in before]
    for o in [o for o in new if o.name.startswith('Icosphere')]:
        bpy.data.objects.remove(o, do_unlink=True)
        new.remove(o)
    return new


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS
horse_objs = import_glb(HORSE_GLB)
man_objs = import_glb(MAN_GLB)
ha = next(o for o in horse_objs if o.type == 'ARMATURE')
hmesh = next(o for o in horse_objs if o.type == 'MESH')
ma = next(o for o in man_objs if o.type == 'ARMATURE')
mmesh = next(o for o in man_objs if o.type == 'MESH')
# The models are flat shaded, so every face has its own corners; weld them
# (the page derives its own normals) to shrink the file.
for mesh_obj in (hmesh, mmesh):
    bm = bmesh.new()
    bm.from_mesh(mesh_obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bm.to_mesh(mesh_obj.data)
    bm.free()
for a in list(bpy.data.actions):
    bpy.data.actions.remove(a)
ha.animation_data_clear()
ma.animation_data_clear()
HB = ha.pose.bones
MB = ma.pose.bones


def upd():
    bpy.context.view_layer.update()


def wmat(arm, pb):
    return arm.matrix_world @ pb.matrix


def set_wmat(arm, pb, m):
    pb.matrix = arm.matrix_world.inverted() @ m
    upd()


def rotate(arm, pb, deg, axis=X, pivot=None):
    """Rotate a pose bone about a world axis through its head (or a pivot). + about X: nose/tail down, legs back."""
    if abs(deg) < 1e-6:
        return
    m = wmat(arm, pb)
    p = m.translation.copy() if pivot is None else Vector(pivot)
    r = Matrix.Translation(p) @ Matrix.Rotation(math.radians(deg), 4, axis) @ Matrix.Translation(-p)
    set_wmat(arm, pb, r @ m)


def aim(arm, pb, local_pt, target):
    """Swing a bone about its head so that a point fixed in it (bone space) lies toward `target`."""
    m = wmat(arm, pb)
    head = m.translation.copy()
    cur = (m @ local_pt) - head
    want = target - head
    if cur.length < 1e-9 or want.length < 1e-9:
        return
    q = cur.rotation_difference(want).to_matrix().to_4x4()
    set_wmat(arm, pb, Matrix.Translation(head) @ q @ Matrix.Translation(-head) @ m)


def head(arm, name):
    return wmat(arm, arm.pose.bones[name]).translation.copy()


def tail(arm, name):
    return arm.matrix_world @ arm.pose.bones[name].tail


def get_locals(arm):
    return {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy(), pb.scale.copy()) for pb in arm.pose.bones}


def set_locals(arm, d):
    for pb in arm.pose.bones:
        loc, rot, scl = d[pb.name]
        pb.location, pb.rotation_quaternion, pb.scale = loc, rot, scl
    upd()


for pb in list(HB) + list(MB):
    pb.rotation_mode = 'QUATERNION'
REST = {pb.name: (Vector((0, 0, 0)), Quaternion(), Vector((1, 1, 1))) for pb in HB}
set_locals(ha, REST)

# ---- leg geometry (rest pose) ----------------------------------------------------
IK_BONE = dict(LF='IKFrontLeg.L', RF='IKFrontLeg.R', LH='IKBackLeg.L', RH='IKBackLeg.R')
HOOF_BONE = dict(LF='FF.L', RF='FF.R', LH='FFB.L', RH='FFB.R')
CHAIN = dict(LF=('FrontUpperLeg.L', 'FrontLowerLeg.L'), RF=('FrontUpperLeg.R', 'FrontLowerLeg.R'),
             LH=('BackLeg.L', 'BackUpperLeg.L', 'BackLowerLeg.L'), RH=('BackLeg.R', 'BackUpperLeg.R', 'BackLowerLeg.R'))
SHOULDER = dict(LF='FrontShoulder.L', RF='FrontShoulder.R')


def fwd_up(v):
    """(forward, up) components of a rest-frame vector."""
    return -v.y, v.z


LEG = {}
for l in LEGS:
    F0 = head(ha, IK_BONE[l])
    bones = CHAIN[l]
    joints = [head(ha, b) for b in bones] + [F0]
    lower = HB[bones[-1]]
    info = dict(F0=F0, root=joints[0], M_IK0=wmat(ha, HB[IK_BONE[l]]).copy(),
                C0=head(ha, HOOF_BONE[l]), M_HOOF0=wmat(ha, HB[HOOF_BONE[l]]).copy(),
                fet_local=wmat(ha, lower).inverted() @ F0,
                lens=[(joints[i + 1] - joints[i]).length for i in range(len(bones))],
                x=0.36 if l[0] == 'L' else -0.36)
    if l[1] == 'H':
        ang = [math.atan2(*reversed(fwd_up(joints[i + 1] - joints[i]))) for i in range(3)]
        info['alpha0'] = ang[0]
        info['k'] = ang[2] - ang[0]
    # Toe: the front of the hoof on the ground.
    vg = hmesh.vertex_groups[HOOF_BONE[l]].index
    hoof = [hmesh.matrix_world @ v.co for v in hmesh.data.vertices
            if any(g.group == vg and g.weight > 0.5 for g in v.groups)]
    info['toe'] = max(fwd_up(p - F0)[0] for p in hoof)
    LEG[l] = info
Z_FET = sum(LEG[l]['F0'].z for l in LEGS) / 4
HIP_REST = (head(ha, 'BackLeg.L') + head(ha, 'BackLeg.R')) / 2
SH_REST = (head(ha, 'FrontUpperLeg.L') + head(ha, 'FrontUpperLeg.R')) / 2
BODY_LEN = (HIP_REST - SH_REST).length
STRAIGHT = 0.997  # front stance leg, share of full length (as straight as at rest)
BREAK = 24        # breakover: the hoof rolls over its toe before lifting (deg)


def rot_x(deg):
    return Matrix.Rotation(math.radians(deg), 4, 'X')


def about(p, m):
    return Matrix.Translation(p) @ m @ Matrix.Translation(-p)


def stance_fetlock(leg, w, t):
    """Fetlock position and hoof angle of a planted hoof (rolling over the toe at the end)."""
    info = LEG[leg]
    flat = Vector((info['x'], -(w.W - dist(t)), Z_FET))
    L = w.off - w.on
    om = BREAK * smooth(w.off - min(0.28 * L, 0.1), w.off, t)
    toe = flat + Vector((0, -info['toe'], -Z_FET))
    return about(toe, rot_x(om)) @ flat, om


def hermite(p0, m0, p1, m1, s):
    s2, s3 = s * s, s * s * s
    return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1


def swing_fetlock(leg, a, b, t):
    """Fetlock and hoof angle between lift-off (window a) and touchdown (window b)."""
    front = leg[1] == 'F'
    T = b.on - a.off
    s = clamp01((t - a.off) / T)
    p0, k0 = stance_fetlock(leg, a, a.off)
    p1, _ = stance_fetlock(leg, b, b.on)
    f0, z0 = fwd_up(p0)
    f1, _ = fwd_up(p1)
    # Leaving the ground and arriving on it at ground speed, a little retracted.
    m0 = -speed(a.off) * T * 0.35
    m1 = -speed(b.on) * T * 0.35
    fw = hermite(f0, m0, f1, m1, s)
    gm, _ = gait_at(t)
    lift = gm['lift']['F' if front else 'H'] * min(1.0, T / 0.3)
    bump = math.sin(math.pi * s ** (0.72 if front else 0.88)) ** 1.25
    z = lerp(z0, Z_FET, smooth(0, 1, s)) + lift * bump
    # The hoof folds back under the leg in flight, then reaches out flat.
    fold = (105 if front else 60) * math.sin(math.pi * s ** 0.8) ** 1.4
    kappa = k0 * (1 - smooth(0, 0.4, s)) + fold - 10 * smooth(0.72, 0.9, s) * (1 - smooth(0.9, 1.0, s))
    return Vector((LEG[leg]['x'], -fw, z)), kappa


def hoof_target(leg, t):
    w, nxt = find(leg, t)
    if nxt is None:
        return stance_fetlock(leg, w, t)
    return swing_fetlock(leg, w, nxt, t)


def stance_pose(leg, w, t):
    """Planted hoof: its transform from rest (rolling over the toe at the end) and the fetlock
    sinking under load (the pastern turning about the coronet while the hoof stays flat)."""
    info = LEG[leg]
    flat = Vector((info['x'], -(w.W - dist(t)), Z_FET))
    L = w.off - w.on
    om = BREAK * smooth(w.off - min(0.28 * L, 0.1), w.off, t)
    toe = flat + Vector((0, -info['toe'], -Z_FET))
    Hm = about(toe, rot_x(om)) @ Matrix.Translation(flat - info['F0'])
    gm, _ = gait_at(t)
    return Hm, gm['psi'] * load_at(leg, t)


def pastern(info, Hm, psi):
    return about(Hm @ info['C0'], rot_x(-psi))


# ---- body ------------------------------------------------------------------------
WITHERS_FIX = None  # per frame, from the front stance legs (see below)


def withers_fix(t):
    if WITHERS_FIX is None:
        return 0.0
    f = min(N - 1.001, max(0.0, t * FPS))
    i = int(f)
    return lerp(WITHERS_FIX[i], WITHERS_FIX[i + 1], f - i)


def body_delta(t):
    """World transform taking the trunk from rest to its pose at t; also the gait pitch (deg, + nose up)."""
    gm, g = gait_at(t)
    dh = gm['hip'] - gm['load']['H'] * at(LOAD_H, t)
    ds = gm['withers'] - gm['load']['F'] * at(LOAD_F, t) + withers_fix(t)
    pitch = math.degrees(math.atan2(ds - dh, BODY_LEN))
    mid_rest = (HIP_REST + SH_REST) / 2
    gait = Matrix.Translation(Vector((0, 0, (ds + dh) / 2))) @ about(mid_rest, rot_x(-pitch))
    r = rear_amount(t)
    if r <= 0:
        return gait, pitch
    hip_gait = gait @ HIP_REST
    hinds = [hoof_target(l, t)[0] for l in ('LH', 'RH')]
    hoof_mid = (hinds[0] + hinds[1]) / 2
    hip_peak = Vector((0, hoof_mid.y + 0.3, Z_FET + 2.02))
    hip = hip_gait.lerp(hip_peak, r)
    th = lerp(pitch, PITCH, r)
    return Matrix.Translation(hip) @ rot_x(-th) @ Matrix.Translation(-HIP_REST), pitch


# The forelegs in the rear: tucked as they leave the ground, then striking
# out in turn (forearm raised, cannon flicked forward), dropping, gathering
# and striking again, and at the end reaching down for the ground. Angles are
# in the trunk's frame (deg): `arm` swings the forearm forward from the trunk's
# down axis, `knee` folds the cannon back from the forearm.
PAW_HZ = 2.3
PAW_KEYS = ((0.0, 38, 132),  # tucked
            (0.3, 66, 34),   # strike
            (0.55, 22, 58),  # drop
            (0.8, 26, 118))  # gather
PAW_TUCK = (38, 132)
PAW_REACH = (20, 14)


def paw_cycle(u):
    """(arm, knee) at cycle phase u, on a closed Catmull-Rom spline through PAW_KEYS."""
    u %= 1.0
    n = len(PAW_KEYS)
    j = max(k for k in range(n) if PAW_KEYS[k][0] <= u)
    u1 = PAW_KEYS[j + 1][0] if j + 1 < n else 1.0
    s = (u - PAW_KEYS[j][0]) / (u1 - PAW_KEYS[j][0])
    a, b, c, d = (PAW_KEYS[(j + k) % n] for k in (-1, 0, 1, 2))
    return tuple(0.5 * (2 * b[q] + (c[q] - a[q]) * s + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * s * s
                        + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * s ** 3) for q in (1, 2))


def fold_target(leg, t, S, fwd, up):
    """Fetlock and hoof angle of a foreleg in the air through the rear."""
    arm, knee = paw_cycle(PAW_HZ * (t - T_UP0) + (0.75 if leg == 'LF' else 0.25))
    w_in = smooth(T_UP0 + 0.05, T_UP0 + 0.3, t)
    w_out = smooth(T_HOLD - 0.05, T_LAND - 0.08, t)
    arm = lerp(lerp(PAW_TUCK[0], arm, w_in), PAW_REACH[0], w_out)
    knee = lerp(lerp(PAW_TUCK[1], knee, w_in), PAW_REACH[1], w_out)
    a, b = LEG[leg]['lens']

    def along(deg):
        r = math.radians(deg)
        return -up * math.cos(r) + fwd * math.sin(r)
    K = S + along(arm) * a
    F = K + along(arm - knee) * b
    c = F - K
    cannon = math.degrees(math.atan2(-c.y, -c.z))  # forward of straight down
    # The hoof folds back with the knee and flicks out with the strike.
    return F, -cannon + lerp(8, 118, clamp01((knee - 14) / 118))


def fold_weight(leg, t):
    w, nxt = find(leg, t)
    if nxt is None or w is None or not (w.off < T_PLANT and nxt.on >= T_LAND - 0.01):
        return 0.0
    return smooth(w.off, w.off + 0.22, t) * (1 - smooth(T_LAND - 0.16, T_LAND - 0.01, t))


def solve_front(S, F, fwd, a, b):
    """Knee position for a two-bone front leg, the knee forward (the cannon folds back)."""
    d = F - S
    dd = max(1e-6, min(d.length, a + b - 1e-4))
    n = d.normalized()
    m = fwd - n * fwd.dot(n)
    m = m.normalized() if m.length > 1e-6 else Vector((0, -1, 0))
    ca = max(-1.0, min(1.0, (a * a + dd * dd - b * b) / (2 * a * dd)))
    A = math.acos(ca)
    return S + a * (math.cos(A) * n + math.sin(A) * m)


def solve_hind(H, F, fwd, info):
    """Stifle and hock for a three-bone hind leg, femur and cannon kept at their rest angle."""
    a, b, c = info['lens']
    k = info['k']
    d = F - H
    u1 = fwd.normalized()
    w = d - u1 * d.dot(u1)
    w = (-w).normalized() if w.length > 1e-6 else Vector((0, 0, 1))
    D = complex(d.dot(u1), d.dot(w))
    Rv = a + c * complex(math.cos(k), math.sin(k))
    R, phi0 = abs(Rv), math.atan2(Rv.imag, Rv.real)
    dd = abs(D)
    ca = max(-1.0, min(1.0, (dd * dd + R * R - b * b) / (2 * R * dd)))
    A = math.acos(ca)
    argD = math.atan2(D.imag, D.real)
    cands = [argD + A - phi0, argD - A - phi0]
    alpha = min(cands, key=lambda x: abs(math.remainder(x - info['alpha0'], 2 * math.pi)))
    P_ = R * complex(math.cos(alpha + phi0), math.sin(alpha + phi0))
    beta = math.atan2((D - P_).imag, (D - P_).real)
    to3 = lambda z: u1 * z.real + w * z.imag
    St = H + to3(a * complex(math.cos(alpha), math.sin(alpha)))
    Ho = St + to3(b * complex(math.cos(beta), math.sin(beta)))
    return St, Ho


# Pass A: the whole ride as numbers (trunk transform, hoof targets, shoulder sling).
def sling(F, S, up, Ls):
    """How far to slide the shoulder along `up` for the leg from S to reach F at length Ls."""
    v = F - S
    vu = v.dot(up)
    disc = vu * vu - (v.length_squared - Ls * Ls)
    return vu + math.sqrt(disc) if disc > 0 else 0.0


def pass_a():
    frames = []
    lift_sling = {}
    for t in TIMES:
        Dm, gait_pitch = body_delta(t)
        fwd = (Dm.to_3x3() @ Vector((0, -1, 0))).normalized()
        up = (Dm.to_3x3() @ Vector((0, 0, 1))).normalized()
        fr = dict(t=t, D=Dm, pitch=gait_pitch, fwd=fwd, up=up, F={}, Hm={}, psi={}, sling={}, need={})
        for l in LEGS:
            info = LEG[l]
            front = l[1] == 'F'
            w_, nxt = find(l, t)
            root = Dm @ info['root']
            Ls = STRAIGHT * sum(info['lens'])
            sl = 0.0
            if nxt is None:
                Hm, psi = stance_pose(l, w_, t)
                F = pastern(info, Hm, psi) @ info['F0']
                if front:
                    # Shoulder sling: in stance the trunk slides along its up axis
                    # so the leg stays straight (the forelimb has no bony joint
                    # with the trunk).
                    fr['need'][l] = sling(F, root, up, Ls)
                    sl = max(-0.25, min(0.18, fr['need'][l]))
                    lift_sling[l] = (w_.off, sl)
            else:
                F, kap = swing_fetlock(l, w_, nxt, t)
                if front:
                    wf = fold_weight(l, t)
                    if wf > 0:
                        Ff, kf = fold_target(l, t, root, fwd, up)
                        F, kap = F.lerp(Ff, wf), lerp(kap, kf, wf)
                    # In the air the sling only lowers the shoulder to reach, and
                    # lets go of what it held at lift-off.
                    sl = max(-0.25, min(0.0, sling(F, root, up, Ls)))
                    t_lo, s_lo = lift_sling.get(l, (t, 0.0))
                    sl += max(0.0, s_lo) * (1 - smooth(t_lo, t_lo + 0.08, t))
                # A hoof in the air never pulls the leg past its length.
                base = root + up * sl
                reach_max = 0.995 * (sum(info['lens']) if front else 2.9)
                if (F - base).length > reach_max:
                    F = base + (F - base).normalized() * reach_max
                Hm, psi = Matrix.Translation(F) @ rot_x(kap) @ Matrix.Translation(-info['F0']), 0.0
            fr['Hm'][l] = Hm
            fr['psi'][l] = psi
            fr['F'][l] = F
            if front:
                fr['sling'][l] = sl
        frames.append(fr)
    return frames


# The trunk rides on its front stance legs like a strut: whatever the sling
# would have to make up on average goes into the height of the withers, and
# the sling only takes the rest.
FRAMES = pass_a()
need = [sum(fr['need'].values()) / len(fr['need']) if fr['need'] else None for fr in FRAMES]
known = [i for i, v in enumerate(need) if v is not None]
for i in range(N):
    if need[i] is None:
        j = bisect.bisect_left(known, i)
        a, b = known[max(0, j - 1)], known[min(len(known) - 1, j)]
        need[i] = need[a] if a == b else lerp(need[a], need[b], (i - a) / (b - a))
WITHERS_FIX = [0.85 * v for v in gaussian_loop(need, 1.6)]
FRAMES = pass_a()

# Secondary motion: neck nod and tail, from the trunk's motion.
CROUP_Z = [(fr['D'] @ HIP_REST).z for fr in FRAMES]
CROUP_V = [(CROUP_Z[min(N - 1, i + 1)] - CROUP_Z[max(0, i - 1)]) * FPS / 2 for i in range(N)]
CROUP_V[0], CROUP_V[-1] = CROUP_V[STRIDE_FRAMES], CROUP_V[N - 1 - STRIDE_FRAMES]
CROUP_V = gaussian_loop(CROUP_V, 1.5)


def lagged(series, i, frames):
    f = i - frames
    if f < 0:
        f += STRIDE_FRAMES
    j = min(N - 2, max(0, int(math.floor(f))))
    return lerp(series[j], series[j + 1], clamp01(f - j))


# ---- rider -------------------------------------------------------------------------
# Seat the man on the horse's back (horse in its rest pose).
set_locals(ha, REST)
deps = bpy.context.evaluated_depsgraph_get()
horse_bvh = BVHTree.FromObject(hmesh, deps)
H_INV = hmesh.matrix_world.inverted()


def surface_z(y, x=0.0):
    o = H_INV @ Vector((x, y, 20))
    d = (H_INV.to_3x3() @ Vector((0, 0, -1))).normalized()
    hit = horse_bvh.ray_cast(o, d)[0]
    return (hmesh.matrix_world @ hit).z


SEAT_Y = -0.15
SEAT_Z = surface_z(SEAT_Y) + 0.12

mroot = next(o for o in man_objs if o.parent is None)
mroot.scale = (RIDER_SCALE,) * 3
upd()
hip_mid = (head(ma, 'UpperLeg.L') + head(ma, 'UpperLeg.R')) / 2
mroot.location = Vector((0, SEAT_Y, SEAT_Z)) - hip_mid
upd()

# Bones in the man rig need real lengths for IK: shin ends at the ankle.
bpy.context.view_layer.objects.active = ma
bpy.ops.object.mode_set(mode='EDIT')
eb = ma.data.edit_bones
for s in ('L', 'R'):
    eb[f'LowerLeg.{s}'].tail = eb[f'Foot.{s}'].head.copy()
bpy.ops.object.mode_set(mode='OBJECT')
upd()

HIP = Vector((0, SEAT_Y, SEAT_Z))
# Targets in the horse's rest frame (they ride along with Torso2).
FOOT_T = {s: HIP + Vector((sx * 0.78, 0.12, -1.38)) for s, sx in (('L', 1), ('R', -1))}
KNEE_P = {s: HIP + Vector((sx * 1.6, -2.2, -0.2)) for s, sx in (('L', 1), ('R', -1))}
ELBOW_P = {s: HIP + Vector((sx * 0.9, 1.6, 0.4)) for s, sx in (('L', 1), ('R', -1))}
# Hand positions relative to the hip (x is mirrored per side).
GRIP = {
    'ride': Vector((0.2, -0.95, 0.6)),
    'pull': Vector((0.22, -0.24, 0.5)),
    'hold': Vector((0.22, -0.42, 0.56)),
    'give': Vector((0.18, -1.12, 0.52)),
}


def empty(name):
    e = bpy.data.objects.new(name, None)
    scene.collection.objects.link(e)
    return e


ik_targets = {}
for s in ('L', 'R'):
    hand_t, elbow_p = empty(f'_HandTarget.{s}'), empty(f'_ElbowPole.{s}')
    ik_targets[s] = (hand_t, elbow_p)
    c = MB[f'LowerArm.{s}'].constraints.new('IK')
    c.target, c.pole_target, c.chain_count = hand_t, elbow_p, 2
    c.pole_angle = math.radians(-90)
    c = MB[f'LowerLeg.{s}'].constraints.new('IK')
    c.target, c.subtarget = ma, f'Foot.{s}'
    c.pole_target, c.pole_subtarget, c.chain_count = ma, f'PoleTarget.{s}', 2
    c.pole_angle = math.radians(-90)

# ---- tack anchors (empties on the horse's bones; drawn as lines in three.js) ------
head_vg = hmesh.vertex_groups['Head'].index
mesh_eval = hmesh.evaluated_get(deps).to_mesh()
head_pts = []
for v_src, v_ev in zip(hmesh.data.vertices, mesh_eval.vertices):
    w = next((g.weight for g in v_src.groups if g.group == head_vg), 0.0)
    if w > 0.6:
        head_pts.append(hmesh.matrix_world @ v_ev.co)
hmesh.evaluated_get(deps).to_mesh_clear()
POLL = head(ha, 'Head')
TIP = min(head_pts, key=lambda p: p.y)
AXIS = (TIP - POLL).normalized()
HEAD_LEN = (TIP - POLL).length


def cast_out(origin, direction, offset):
    """From inside the body outward; returns the surface hit pushed out by offset."""
    o = H_INV @ origin
    d = (H_INV.to_3x3() @ direction).normalized()
    hit = horse_bvh.ray_cast(o, d)[0]
    if hit is None:
        return None
    return hmesh.matrix_world @ hit + direction.normalized() * offset


def cast_in(origin, target, offset):
    """From outside the body toward a point inside; returns the first surface hit."""
    d = (target - origin).normalized()
    o = H_INV @ origin
    hit = horse_bvh.ray_cast(o, (H_INV.to_3x3() @ d).normalized())[0]
    if hit is None:
        return None
    return hmesh.matrix_world @ hit - d * offset


def ring(center, normal, n, offset, a0=0.0, a1=2 * math.pi, closed=True):
    e1 = X.copy()
    e2 = normal.cross(e1).normalized()
    e1 = e2.cross(normal).normalized()
    pts = []
    for i in range(n if closed else n + 1):
        a = a0 + (a1 - a0) * i / n
        p = cast_out(center, e1 * math.cos(a) + e2 * math.sin(a), offset)
        if p is not None:
            pts.append(p)
    return pts


tack = {}
up_axis = AXIS.cross(X).normalized()  # roughly "up" across the face
if up_axis.z < 0:
    up_axis = -up_axis
tack['Loop_Noseband'] = (ring(POLL + AXIS * HEAD_LEN * 0.66, AXIS, 14, 0.035), 'Head')
tack['Loop_Crown'] = (ring(POLL + AXIS * HEAD_LEN * 0.04, (AXIS + Vector((0, 0.9, 0.0))).normalized(), 14, 0.035), 'Head')
# Browband: across the forehead only (upper half of a ring just ahead of the ears).
tack['Path_Brow'] = (ring(POLL + AXIS * HEAD_LEN * 0.16, AXIS, 8, 0.04, a0=0.15 * math.pi, a1=0.85 * math.pi, closed=False), 'Head')
# Bit rings at the corners of the mouth.
mouth = POLL + AXIS * HEAD_LEN * 0.86
for s, sx in (('L', 1), ('R', -1)):
    tack[f'Bit_{s}'] = ([cast_out(mouth - up_axis * HEAD_LEN * 0.06, Vector((sx, 0, 0)), 0.06)], 'Head')
# Cheekpieces: crown ring's side points down to the bits.
crown = tack['Loop_Crown'][0]
for s, sx in (('L', 1), ('R', -1)):
    side = max(crown, key=lambda q: q.x * sx)
    bit = tack[f'Bit_{s}'][0][0]
    tack[f'Path_Cheek{s}'] = ([side.lerp(bit, i / 4) for i in range(5)], 'Head')
# Girth: a ring around the barrel just behind the elbows.
girth_c = Vector((0, SEAT_Y - 0.45, surface_z(SEAT_Y - 0.45) - 0.75))
tack['Loop_Girth'] = (ring(girth_c, Vector((0, 1, -0.25)).normalized(), 18, 0.04), 'Torso2')
# Saddle: stirrup bars on each side, pommel and cantle arches over the back.
for s, sx in (('L', 1), ('R', -1)):
    bar = cast_in(Vector((sx * 4, SEAT_Y - 0.3, SEAT_Z - 0.12)), Vector((0, SEAT_Y - 0.3, SEAT_Z - 0.12)), -0.05)
    tack[f'Stirrup_{s}'] = ([bar], 'Torso2')
for name, y, lift in (('Pommel', SEAT_Y - 0.62, 0.16), ('Cantle', SEAT_Y + 0.62, 0.2)):
    c = Vector((0, y, surface_z(y) - 0.45))
    arch = ring(c, Vector((0, 1, 0)), 8, 0.05, a0=0.12 * math.pi, a1=0.88 * math.pi, closed=False)
    top = max(p.z for p in arch)
    tack[f'Path_{name}'] = ([p + Vector((0, 0, lift * max(0.0, 1 - (top - p.z) / 0.5))) for p in arch], 'Torso2')

# Names the page looks for: Tack_<Loop|Path>_<Name>_<ii>, Tack_Bit_<s>, Tack_Stirrup_<s>.
for name, (pts, bone) in tack.items():
    for i, p in enumerate(pts):
        e = empty(f'Tack_{name}_{i:02d}' if len(pts) > 1 else f'Tack_{name}')
        e.empty_display_size = 0.05
        e.parent = ha
        e.parent_type = 'BONE'
        e.parent_bone = bone
        upd()
        e.matrix_world = Matrix.Translation(p)
upd()

TORSO2_REST = wmat(ha, HB['Torso2']).copy()
BODY_REST = wmat(ha, HB['Body']).copy()
RIDER_ROOT_REST = wmat(ma, MB['Bone']).copy()
FOOT_REST = {s: wmat(ma, MB[f'Foot.{s}']).copy() for s in ('L', 'R')}
MAN_REST = {pb.name: (Vector((0, 0, 0)), Quaternion(), Vector((1, 1, 1))) for pb in MB}


# ---- pass B: pose the horse ---------------------------------------------------------
def pose_horse(i):
    fr = FRAMES[i]
    t = fr['t']
    set_locals(ha, REST)
    set_wmat(ha, HB['Body'], fr['D'] @ BODY_REST)
    r = rear_amount(t)
    _, g = gait_at(t)
    # Neck and head: the head nods against the trunk (down as the fores take
    # the load), the neck rises and the poll flexes as the horse collects.
    nod = at(LOAD_F, t - 0.05)
    spd = speed(t) / (GALLOP['stride'] * GALLOP['f'])
    # In the rear the head tosses with the strikes.
    toss = math.sin(2 * math.pi * PAW_HZ * (t - T_UP0)) * smooth(T_UP0 + 0.2, T_PEAK, t) * (1 - smooth(T_HOLD, T_LAND, t))
    neck = -0.55 * fr['pitch'] + 7 * (nod - 0.55) * (1 - g * 0.5) + 9 * spd * (1 - g) - 14 * g + 22 * r + 6 * toss
    rotate(ha, HB['Neck1'], neck * 0.6)
    rotate(ha, HB['Neck2'], neck * 0.25)
    rotate(ha, HB['Neck3'], 6 * g + 8 * r)
    rotate(ha, HB['Head'], 16 * g + 20 * r - 0.3 * neck - 6 * toss)
    # Tail: carried up at speed, trailing the croup's rise and fall.
    for k in range(1, 8):
        v = lagged(CROUP_V, i, 1.2 * k)
        base = (14 if k == 1 else 9) * spd + 30 * r * (1 if k == 1 else 0.3)
        rotate(ha, HB[f'Tail{k}'], base - 7 * v * (0.5 + 0.1 * k))
    # Ears forward when collected, back a touch at speed.
    for s in ('L', 'R'):
        rotate(ha, HB[f'Ear1.{s}'], -14 * spd * (1 - g))
    # Front legs: shoulder sling, hoof, then two-bone IK.
    for l in LEGS:
        F, Hm = fr['F'][l], fr['Hm'][l]
        if l in SHOULDER:
            m = wmat(ha, HB[SHOULDER[l]])
            set_wmat(ha, HB[SHOULDER[l]], Matrix.Translation(fr['up'] * fr['sling'][l]) @ m)
        info = LEG[l]
        set_wmat(ha, HB[IK_BONE[l]], pastern(info, Hm, fr['psi'][l]) @ Hm @ info['M_IK0'])
        set_wmat(ha, HB[HOOF_BONE[l]], Hm @ info['M_HOOF0'])
        bones = CHAIN[l]
        if l[1] == 'F':
            a, b = info['lens']
            S = head(ha, bones[0])
            E = solve_front(S, F, fr['fwd'], a, b)
            aim(ha, HB[bones[0]], Vector((0, HB[bones[0]].bone.length, 0)), E)
            aim(ha, HB[bones[1]], info['fet_local'], F)
        else:
            H = head(ha, bones[0])
            St, Ho = solve_hind(H, F, fr['fwd'], info)
            aim(ha, HB[bones[0]], Vector((0, HB[bones[0]].bone.length, 0)), St)
            aim(ha, HB[bones[1]], Vector((0, HB[bones[1]].bone.length, 0)), Ho)
            aim(ha, HB[bones[2]], info['fet_local'], F)


horse_frames, horse_hd, ik_err, knee = [], [], 0.0, 0.0
for i in range(N):
    pose_horse(i)
    for l in LEGS:
        lower = HB[CHAIN[l][-1]]
        e = ((wmat(ha, lower) @ LEG[l]['fet_local']) - FRAMES[i]['F'][l]).length
        ik_err = max(ik_err, e)
        if l[1] == 'F' and find(l, FRAMES[i]['t'])[1] is None:
            u = (head(ha, CHAIN[l][1]) - head(ha, CHAIN[l][0])).normalized()
            v = (FRAMES[i]['F'][l] - head(ha, CHAIN[l][1])).normalized()
            knee = max(knee, math.degrees(u.angle(v)))
    horse_frames.append(get_locals(ha))
    horse_hd.append(wmat(ha, HB['Torso2']) @ TORSO2_REST.inverted())
for l in LEGS:
    print(l, 'down', ' '.join(f'{w.on:.2f}-{w.off:.2f}' for w in WINS[l] if w.off > 0 and w.on < T_END))
print(f'IK reach error {ik_err:.4f}, front knee bend in stance up to {knee:.1f} deg')


# ---- pass C: the rider ----------------------------------------------------------------
SEAT_Z_T = [(hd @ HIP).z for hd in horse_hd]
SEAT_LP = gaussian_loop(SEAT_Z_T, 0.07 * FPS)
PITCH_T = [fr['pitch'] for fr in FRAMES]


def seat_clear(t):
    """Light seat at the gallop, sitting deep from the pull to the departure."""
    return 0.07 * (1 - smooth(T_PULL - 0.05, T_PULL + 0.25, t) + smooth(T_GO + 0.1, T_GO + 0.7, t))


def grip_at(t):
    g = GRIP['ride'].lerp(GRIP['pull'], smooth(T_PULL - 0.05, T_PULL + 0.3, t))
    g = g.lerp(GRIP['hold'], smooth(T_UP0, T_PEAK, t))
    return g.lerp(GRIP['give'], smooth(T_LAND - 0.25, T_LAND + 0.2, t))


def lean_at(t, rear_pitch):
    """Upper-body lean relative to the horse (deg, + = forward)."""
    lean = 36 + (-12 - 36) * smooth(T_PULL - 0.05, T_PULL + 0.3, t)
    lean += 1.05 * rear_pitch
    lean += (34 - (-12)) * smooth(T_LAND - 0.3, T_LAND + 0.15, t)
    return lean


def pose_rider(i):
    t = TIMES[i]
    hd = horse_hd[i]
    set_locals(ma, MAN_REST)
    # The rider's seat smooths out the horse's bounce, and the pelvis rocks less than the horse.
    seat = hd @ HIP
    lift = Vector((0, 0, SEAT_LP[i] - SEAT_Z_T[i] + seat_clear(t)))
    steady = about(seat, rot_x(0.5 * PITCH_T[i] * (1 - rear_amount(t))))
    root = Matrix.Translation(lift) @ steady @ hd
    set_wmat(ma, MB['Bone'], root @ RIDER_ROOT_REST)
    # Feet stay in the stirrups (on the horse), knees forward and out.
    for s in ('L', 'R'):
        set_wmat(ma, MB[f'Foot.{s}'], hd @ Matrix.Translation(FOOT_T[s] - FOOT_REST[s].translation) @ FOOT_REST[s])
        pm = wmat(ma, MB[f'PoleTarget.{s}']).copy()
        pm.translation = hd @ KNEE_P[s]
        set_wmat(ma, MB[f'PoleTarget.{s}'], pm)
    rear_pitch = PITCH * rear_amount(t)
    lean = lean_at(t, rear_pitch)
    rotate(ma, MB['Abdomen'], lean * 0.55)
    rotate(ma, MB['Torso'], lean * 0.45)
    # Eyes stay on the horizon: undo most of the torso's tilt in the world.
    tilt = lean - rear_pitch - PITCH_T[i] * 0.5
    rotate(ma, MB['Neck'], -tilt * 0.4)
    rotate(ma, MB['Head'], -tilt * 0.4)
    # Hands on the reins, following the horse's mouth at the gallop.
    g = grip_at(t)
    follow = 0.06 * (at(LOAD_F, t - 0.05) - 0.55) * (1 - smooth(T_PULL - 0.05, T_PULL + 0.3, t))
    for s, sx in (('L', 1), ('R', -1)):
        hand_t, elbow_p = ik_targets[s]
        hand_t.location = hd @ (HIP + Vector((sx * g.x, g.y - follow, g.z - follow * 0.5)))
        elbow_p.location = hd @ ELBOW_P[s]
    upd()


def visual_locals(arm):
    """Pose locals including what the IK constraints did."""
    out = {}
    for pb in arm.pose.bones:
        m = arm.convert_space(pose_bone=pb, matrix=pb.matrix, from_space='POSE', to_space='LOCAL')
        loc, rot, scl = m.decompose()
        out[pb.name] = (loc, rot, scl)
    return out


rider_frames = []
for i in range(N):
    pose_rider(i)
    rider_frames.append(visual_locals(ma))

# Bake: drop the IK, key every frame into one action per armature.
for pb in MB:
    for c in list(pb.constraints):
        pb.constraints.remove(c)
for s in ('L', 'R'):
    for e in ik_targets[s]:
        bpy.data.objects.remove(e, do_unlink=True)


def bake(arm, frames, name):
    arm.animation_data_create()
    act = bpy.data.actions.new(name)
    arm.animation_data.action = act
    for k, pose in enumerate(frames):
        for pb in arm.pose.bones:
            loc, rot, _ = pose[pb.name]
            pb.location, pb.rotation_quaternion = loc, rot
            pb.keyframe_insert('location', frame=k, group=pb.name)
            pb.keyframe_insert('rotation_quaternion', frame=k, group=pb.name)


bake(ha, horse_frames, 'Intro_Horse')
bake(ma, rider_frames, 'Intro_Rider')
# Distance travelled, along -Y (forward); the page moves the horse by exactly this.
prog = empty('Progress')
prog.animation_data_create()
prog.animation_data.action = bpy.data.actions.new('Intro_Progress')
for k, t in enumerate(TIMES):
    prog.location = (0, -dist(t), 0)
    prog.keyframe_insert('location', frame=k)
scene.frame_start, scene.frame_end = 0, N - 1

bpy.ops.export_scene.gltf(
    filepath=OUT_GLB,
    export_format='GLB',
    export_animation_mode='SCENE',
    export_frame_range=True,
    export_force_sampling=True,
    export_frame_step=1,
    export_optimize_animation_size=True,
    export_copyright=COPYRIGHT,
    export_cameras=False,
    export_lights=False,
    # The page samples the surface and derives its own normals: positions,
    # skin weights and material names are all it needs.
    export_normals=False,
    export_texcoords=False,
    export_tangents=False,
    export_apply=False,
    export_yup=True,
)
print(f'exported {OUT_GLB} ({os.path.getsize(OUT_GLB)} bytes), clip {T_END:.3f}s, '
      f'gallop {P:.4f}s/stride at {GALLOP["stride"] * GALLOP["f"]:.2f} u/s')
print(f'CLIP = {{ pull: {T_PULL:.3f}, up: {T_UP0:.3f}, peak: {T_PEAK:.3f}, hold: {T_HOLD:.3f}, land: {T_LAND:.3f} }}')

if SHEET:
    os.makedirs(SHEET, exist_ok=True)
    sc = scene
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.color_type = 'MATERIAL'
    sc.display.shading.show_cavity = True
    sc.render.resolution_x, sc.render.resolution_y = 360, 300
    cam = bpy.data.objects.new('SheetCam', bpy.data.cameras.new('SheetCam'))
    sc.collection.objects.link(cam)
    cam.data.type = 'ORTHO'
    sc.camera = cam
    # Ground line.
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, -0.01))

    def shot(path, ortho, loc, target):
        cam.data.ortho_scale = ortho
        cam.location = loc
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)

    stride = [k * P / 12 for k in range(12)]
    for i, tp in enumerate(stride):
        sc.frame_set(int(round(tp * FPS)))
        shot(f'{SHEET}/gallop_{i:02d}.png', 9, (18, 0.3, 2.6), (0, 0.3, 2.6))
    story = [T_PULL + k * (T_UP0 + 0.1 - T_PULL) / 6 for k in range(6)] + \
            [T_PEAK - 0.1, T_PEAK + 0.25, T_HOLD, T_HOLD + 0.25, T_LAND, T_LAND + 0.15] + \
            [T_GO + k * (T_END - T_GO) / 8 for k in range(1, 9)]
    for i, tp in enumerate(story):
        sc.frame_set(min(N - 1, int(round(tp * FPS))))
        shot(f'{SHEET}/story_{i:02d}_{tp:.2f}.png', 10, (18, 0.3, 3.2), (0, 0.3, 3.2))
    for i in range(12):
        tp = T_UP0 + i * (T_LAND - T_UP0) / 11
        sc.frame_set(int(round(tp * FPS)))
        shot(f'{SHEET}/rear_{i:02d}_{tp:.2f}.png', 8, (18, -0.6, 3.4), (0, -0.6, 3.4))
    sc.frame_set(int(round(0.3 * FPS)))
    shot(f'{SHEET}/front34.png', 8, (9, -7, 4.5), (0, 0, 2.4))
