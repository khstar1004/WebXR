"""
Open the exported Isaac Sim stage with OpenUSD itself and check it the way
Isaac Sim will read it. Needs `pxr` (pip install usd-core); run by
`dev/isaac-smoke.mjs`, which skips when no Python has it.

    python dev/isaac_check.py <export dir> <public/site/yangpyeong>

Prints one JSON object: the checks, each {name, ok, detail}.
Independent of the exporter on purpose: the ground height is sampled here
from heights.bin with its own bilinear, not with src/world/Heightfield.js.
"""

import json
import math
import os
import sys

import numpy as np
from pxr import Gf, Sdf, Usd, UsdGeom, UsdPhysics, UsdShade, UsdUtils

out_dir, site_dir = sys.argv[1], sys.argv[2]
checks = []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})


meta = json.load(open(os.path.join(site_dir, "terrain.json"), encoding="utf8"))
manifest = json.load(open(os.path.join(out_dir, "manifest.json"), encoding="utf8"))
g = meta["grid"]
b = meta["bounds"]
H = np.fromfile(os.path.join(site_dir, meta["heights"]["file"]), dtype="<i2").reshape(g, g) / 100.0
cx = (b["minX"] + b["maxX"]) / 2
cz = (b["minZ"] + b["maxZ"]) / 2


def ground_at_stage(X, Y):
    """Bilinear height under a stage point (X east, Y north from the centre)."""
    x, z = X + cx, -Y + cz
    u = min(g - 1, max(0.0, (x - b["minX"]) / (b["maxX"] - b["minX"]) * (g - 1)))
    v = min(g - 1, max(0.0, (z - b["minZ"]) / (b["maxZ"] - b["minZ"]) * (g - 1)))
    c0, r0 = min(int(u), g - 2), min(int(v), g - 2)
    tu, tv = u - c0, v - r0
    top = H[r0, c0] + (H[r0, c0 + 1] - H[r0, c0]) * tu
    bot = H[r0 + 1, c0] + (H[r0 + 1, c0 + 1] - H[r0 + 1, c0]) * tu
    return top + (bot - top) * tv


# ---- the stage opens, in the frame Isaac expects ------------------------------
stage = Usd.Stage.Open(os.path.join(out_dir, manifest["stage"]))
errors = stage.GetCompositionErrors() if hasattr(stage, "GetCompositionErrors") else []
check("the stage opens with no composition errors", stage and not errors, "; ".join(str(e) for e in errors[:3]))
check(
    "Z up, metres, World is the default prim",
    UsdGeom.GetStageUpAxis(stage) == UsdGeom.Tokens.z and UsdGeom.GetStageMetersPerUnit(stage) == 1.0 and stage.GetDefaultPrim().GetPath() == Sdf.Path("/World"),
    f"{UsdGeom.GetStageUpAxis(stage)} {UsdGeom.GetStageMetersPerUnit(stage)}",
)
frame = stage.GetRootLayer().customLayerData.get("webxr:twinFrame", {})
check("the console's scale factor travels with the stage", abs(frame.get("scale", 0) - manifest["frame"]["scale"]) < 1e-9 and frame.get("scale", 0) > 10, frame.get("scale"))

# ---- the ground -------------------------------------------------------------
pts_all, faces_up, st_ok, total_faces = [], 0, True, 0
for name in ("Terrain", "Road"):
    mesh = UsdGeom.Mesh(stage.GetPrimAtPath(f"/World/Ground/{name}"))
    P = np.array(mesh.GetPointsAttr().Get())
    idx = np.array(mesh.GetFaceVertexIndicesAttr().Get()).reshape(-1, 4)
    a, bb, c = P[idx[:, 0]], P[idx[:, 1]], P[idx[:, 2]]
    n = np.cross(bb - a, c - a)
    faces_up += int((n[:, 2] > 0).sum())
    total_faces += len(idx)
    st = np.array(UsdGeom.PrimvarsAPI(mesh).GetPrimvar("st").Get())
    st_ok &= bool(len(st) == len(P) and st.min() > -0.01 and st.max() < 1.01)
    pts_all.append(P)
check("every ground face winds up toward +Z (Isaac renders and collides the top side)", faces_up == total_faces, f"{faces_up}/{total_faces}")
check("orthophoto coordinates cover the ground inside [0, 1]", st_ok)
P = np.concatenate(pts_all)
rng = np.random.default_rng(7)
sample = P[rng.choice(len(P), 400, replace=False)]
err = max(abs(p[2] - ground_at_stage(p[0], p[1])) for p in sample)
check("ground vertices sit on the twin heightfield (independent bilinear)", err < 0.011, f"max {err * 100:.2f} cm over 400 vertices")
ext = (P[:, 0].min(), P[:, 0].max(), P[:, 1].min(), P[:, 1].max())
check(
    "the block spans 193 m each way about the origin",
    abs(ext[1] - ext[0] - (b["maxX"] - b["minX"])) < 0.01 and abs(ext[3] - ext[2] - (b["maxZ"] - b["minZ"])) < 0.01 and abs(ext[0] + ext[1]) < 0.01,
    [round(e, 2) for e in ext],
)
# North really is +Y: WebXR z runs south, so heightfield row 0 (minZ) is the
# stage's north edge. Compare that edge's vertices with row 0 itself.
edge = P[np.abs(P[:, 1] - P[:, 1].max()) < 1e-3]
edge = edge[np.argsort(edge[:, 0])]
row0 = H[0, :: max(1, (g - 1) // (len(edge) - 1))][: len(edge)]
south = H[g - 1, :: max(1, (g - 1) // (len(edge) - 1))][: len(edge)]
check(
    "north is +Y: the stage's north edge is the heightfield's first row, not its last",
    np.abs(edge[:, 2] - row0).max() < 0.011 and np.abs(edge[:, 2] - south).max() > 0.5,
    f"{len(edge)} edge vertices",
)

# ---- physics ----------------------------------------------------------------
ps = [p for p in stage.Traverse() if p.IsA(UsdPhysics.Scene)]
check("a physics scene with gravity down -Z", len(ps) == 1 and tuple(UsdPhysics.Scene(ps[0]).GetGravityDirectionAttr().Get()) == (0, 0, -1))
gp = [stage.GetPrimAtPath(f"/World/Ground/{n}") for n in ("Terrain", "Road")]
check("both ground meshes collide as triangle meshes", all(p.HasAPI(UsdPhysics.CollisionAPI) and UsdPhysics.MeshCollisionAPI(p).GetApproximationAttr().Get() == "none" for p in gp))
fr = []
for p in gp:
    mat, _ = UsdShade.MaterialBindingAPI(p).ComputeBoundMaterial("physics")
    fr.append(mat and UsdPhysics.MaterialAPI(mat.GetPrim()).GetStaticFrictionAttr().Get())
check("each ground surface has its own physics material", all(fr) and fr[0] != fr[1], fr)
cols = [p for p in Usd.PrimRange(stage.GetPrimAtPath("/World/Colliders")) if p.HasAPI(UsdPhysics.CollisionAPI)]
check("the walk-mask obstacles are colliders, invisible", len(cols) == manifest["colliders"] and all(UsdGeom.Imageable(p).ComputeVisibility() == "invisible" for p in cols), len(cols))
bad = 0
for p in cols:
    m = UsdGeom.Xformable(p).ComputeLocalToWorldTransform(0)
    t = m.ExtractTranslation()
    h = p.GetAttribute("height").Get() if p.GetAttribute("height") else p.GetAttribute("xformOp:scale").Get()[2]
    if abs(t[2] - h / 2 - ground_at_stage(t[0], t[1])) > 0.02:
        bad += 1
check("every collider stands on the ground", bad == 0, f"{bad} off the ground")

# ---- the wood and the site works ---------------------------------------------
instancers = [UsdGeom.PointInstancer(p) for p in stage.Traverse() if p.IsA(UsdGeom.PointInstancer)]
n_inst, off_ground, scale_bad, src_bad, empty = 0, 0, 0, 0, []
rows, inst_rows = meta["scatter"]["rows"], meta["scatter"]["installations"]
for pi in instancers:
    protos = pi.GetPrototypesRel().GetTargets()
    proto = stage.GetPrimAtPath(protos[0])
    meshes = [p for p in Usd.PrimRange(proto, Usd.TraverseInstanceProxies()) if p.IsA(UsdGeom.Mesh)]
    if not meshes:
        empty.append(str(pi.GetPath()))
        continue
    pos = np.array(pi.GetPositionsAttr().Get())
    scl = np.array(pi.GetScalesAttr().Get())
    src = list(pi.GetPrim().GetAttribute("webxr:source").Get())
    n_inst += len(pos)
    for i, p in enumerate(pos):
        if abs(p[2] - ground_at_stage(p[0], p[1])) > 0.011:
            off_ground += 1
        kind, key = src[i].split(":", 1)
        row = rows[int(key)] if kind == "rows" else inst_rows[int(key)] if kind == "installations" else None
        if row is not None:
            # The row's own (x, z) is where the instance stands.
            if abs(p[0] - (row[1] - cx)) > 0.002 or abs(p[1] + (row[2] - cz)) > 0.002:
                src_bad += 1
check("every instancer's prototype resolves to meshes", not empty and len(instancers) == len(manifest["instancers"]), empty or len(instancers))
check("instance count matches the field", n_inst == manifest["instances"], n_inst)
check("every instance stands on the ground", off_ground == 0, f"{off_ground} off")
check("every instance is where its terrain.json row puts it (webxr:source)", src_bad == 0, f"{src_bad} misplaced")

# Instance heights: the world bbox of a few instances equals the row's height.
bbox = UsdGeom.BBoxCache(0, [UsdGeom.Tokens.default_, UsdGeom.Tokens.render])
h_err, h_n = 0.0, 0
for pi in instancers:
    src = list(pi.GetPrim().GetAttribute("webxr:source").Get())
    xf = pi.ComputeInstanceTransformsAtTime(0, 0)
    proto = stage.GetPrimAtPath(pi.GetPrototypesRel().GetTargets()[0])
    rb = bbox.ComputeUntransformedBound(proto).ComputeAlignedRange()
    for i in range(min(3, len(src))):
        kind, key = src[i].split(":", 1)
        if kind != "rows":
            continue
        want = rows[int(key)][3]
        if want <= 0:
            continue
        m = Gf.Matrix4d(xf[i])
        k = Gf.Vec3d(m.TransformDir(Gf.Vec3d(0, 0, 1))).GetLength()
        got = (rb.GetMax()[2] - rb.GetMin()[2]) * k
        base = rb.GetMin()[2]
        h_err = max(h_err, abs(got - want), abs(base) * k)
        h_n += 1
check("instances are as tall as the twin says, base on the ground", h_n > 10 and h_err < 0.02, f"max err {h_err * 100:.1f} cm over {h_n}")

# ---- labels and looks --------------------------------------------------------
unlabelled, unbound, missing_tex, classes = [], [], set(), {}
for p in Usd.PrimRange(stage.GetPseudoRoot(), Usd.TraverseInstanceProxies()):
    if not p.IsA(UsdGeom.Gprim) or UsdGeom.Imageable(p).ComputeVisibility() == "invisible" or UsdGeom.Imageable(p).ComputePurpose() == "guide":
        continue
    q, label = p, None
    while q and not q.IsPseudoRoot():
        a = q.GetAttribute("semantics:labels:class")
        if a and a.Get():
            label = a.Get()[0]
            old = q.GetAttribute("semantic:Semantics:params:semanticData").Get()
            if old != label:
                label = None
            break
        q = q.GetParent()
    if label is None:
        unlabelled.append(str(p.GetPath()))
    else:
        classes[label] = classes.get(label, 0) + 1
    if p.IsA(UsdGeom.Mesh):
        mat, _ = UsdShade.MaterialBindingAPI(p).ComputeBoundMaterial()
        if not mat:
            unbound.append(str(p.GetPath()))
            continue
        for s in Usd.PrimRange(mat.GetPrim()):
            f = s.GetAttribute("inputs:file")
            if f and f.Get():
                path = f.Get().resolvedPath
                if not path or not os.path.exists(path):
                    missing_tex.add(f.Get().path)
check("every drawn prim carries a class label, both schemas agreeing", not unlabelled, unlabelled[:3] or classes)
check("the labels are the synthetic-capture classes", set(classes) <= {"terrain", "road", "tree", "undergrowth", "rock", "structure", "range_target", "person", "vehicle", "quadruped_robot"}, sorted(classes))
check("every mesh has a material", not unbound, unbound[:3])
check("every texture a material names is on disk", not missing_tex, sorted(missing_tex)[:3])

# ---- moving actors (only with --actors) ------------------------------------------
if manifest.get("actors"):
    rec = json.load(open(os.path.join(sys.argv[3], "tracks.json"), encoding="utf8"))
    hz = rec["hz"]
    check("the stage's clock covers the recorded run", stage.GetEndTimeCode() == manifest["actors"]["endTimeCode"] and stage.GetTimeCodesPerSecond() == hz, f"{stage.GetEndTimeCode()} @ {stage.GetTimeCodesPerSecond()} Hz")
    pos_err, ground_err, head_bad, head_n, roll, kin, crab, crab_n = 0.0, 0.0, 0, 0, 0.0, True, 0, 0
    for a in rec["actors"]:
        prim = stage.GetPrimAtPath(f"/World/Actors/{a['id'].replace('-', '_')}")
        kin &= bool(prim and UsdPhysics.RigidBodyAPI(prim).GetKinematicEnabledAttr().Get())
        x = UsdGeom.Xformable(prim)
        sm = a["samples"]
        for i in range(0, len(sm), 7):
            t, mx, mz, yaw, pitch, held = sm[i]
            m = x.ComputeLocalToWorldTransform(t * hz)
            p = m.ExtractTranslation()
            pos_err = max(pos_err, abs(p[0] - (mx - cx)), abs(p[1] + (mz - cz)))
            ground_err = max(ground_err, abs(p[2] - ground_at_stage(p[0], p[1])))
            # The model faces its own -Y (three's +z); it must face where the track goes.
            fwd = m.TransformDir(Gf.Vec3d(0, -1, 0))
            right = m.TransformDir(Gf.Vec3d(1, 0, 0))
            roll = max(roll, abs(right[2]))
            # The recorded heading and pitch, exactly: forward is (sin yaw, -cos yaw) on the stage.
            want = Gf.Vec3d(math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), -math.sin(pitch))
            head_n += 1
            if (fwd.GetNormalized() - want).GetLength() > 1e-3:
                head_bad += 1
            # How far off the direction of travel that heading is (sidesteps, corners): reported, not judged.
            if 0 < i < len(sm) - 1 and not held:
                dx, dy = sm[i + 1][1] - sm[i - 1][1], -(sm[i + 1][2] - sm[i - 1][2])
                if math.hypot(dx, dy) > 0.15:
                    crab_n += 1
                    if abs(abs((fwd[0] * dx + fwd[1] * dy) / (math.hypot(fwd[0], fwd[1]) * math.hypot(dx, dy))) - 1) > 0.03:
                        crab += 1
    check("every actor is a kinematic body", kin)
    check("each actor is where the field had it, on the stage's ground", pos_err < 0.002 and ground_err < 0.011, f"xy {pos_err * 100:.2f} cm, ground {ground_err * 100:.2f} cm")
    check("each actor faces the field's recorded heading and pitch", head_n > 100 and head_bad == 0, f"{head_bad}/{head_n} off; heading >14° from travel in {crab}/{crab_n} moving samples (sidesteps, corners)")
    check("pitch is about the body's own axle: nothing rolls", roll < 1e-4, f"max roll {math.degrees(math.asin(min(1, roll))):.3f}°")
    v = next(a for a in rec["actors"] if a["kind"] == "vehicle")
    check("the vehicle pitches with the grade", max(abs(s_[4]) for s_ in v["samples"]) > 0.01, f"max {math.degrees(max(abs(s_[4]) for s_ in v['samples'])):.1f}°")

# ---- rig cameras (only with --actors and viewpoints.json) -------------------------
vp_path = os.path.join(sys.argv[3], "viewpoints.json") if len(sys.argv) > 3 else None
if manifest.get("cameras") and vp_path and os.path.exists(vp_path):
    vp = json.load(open(vp_path, encoding="utf8"))
    RIG_H = {"quadruped": 0.55, "humanoid": 1.3, "uav": 25.0}
    dir_err, fov_err, h_err, n_cam, uav_down = 0.0, 0.0, 0.0, 0, True
    for c in vp["cameras"]:
        prim = stage.GetPrimAtPath(f"/World/Cameras/{(c['view'] + '_' + c['rig']).replace('-', '_')}")
        if not prim:
            continue
        n_cam += 1
        cam = UsdGeom.Camera(prim)
        m = UsdGeom.Xformable(prim).ComputeLocalToWorldTransform(0)
        look = m.TransformDir(Gf.Vec3d(0, 0, -1)).GetNormalized()
        up = m.TransformDir(Gf.Vec3d(0, 1, 0)).GetNormalized()
        # three.js: rotate (0, 0, -1) by the camera quaternion (x, y, z, w), then (x, y, z) -> (x, -z, y).
        qx, qy, qz, qw = c["quaternion"]
        f3 = Gf.Rotation(Gf.Quatd(qw, qx, qy, qz)).TransformDir(Gf.Vec3d(0, 0, -1))
        u3 = Gf.Rotation(Gf.Quatd(qw, qx, qy, qz)).TransformDir(Gf.Vec3d(0, 1, 0))
        dir_err = max(dir_err, (look - Gf.Vec3d(f3[0], -f3[2], f3[1])).GetLength(), (up - Gf.Vec3d(u3[0], -u3[2], u3[1])).GetLength())
        vfov = math.degrees(2 * math.atan(cam.GetVerticalApertureAttr().Get() / (2 * cam.GetFocalLengthAttr().Get())))
        fov_err = max(fov_err, abs(vfov - c["fovDeg"]))
        t = m.ExtractTranslation()
        above = t[2] - ground_at_stage(t[0], t[1])
        h_err = max(h_err, abs(above - c["aboveGroundM"]))
        if c["rig"] in RIG_H:
            h_err = max(h_err, abs(above - RIG_H[c["rig"]]))
        if c["rig"] == "uav":
            uav_down &= look[2] < -0.999
    check("every recorded rig camera is on the stage", n_cam == len(vp["cameras"]) == manifest["cameras"]["count"], n_cam)
    check("each camera looks where the WebXR capture's camera looked (and is upright the same)", dir_err < 1e-4, f"max {math.degrees(dir_err):.4f}° (6-decimal quaternions, float orient)")
    check("vertical field of view as the rig's", fov_err < 1e-3, f"max {fov_err:.4f}°")
    check("each rig at its height over the twin's ground (quadruped 0.55, humanoid 1.3, UAV 25 m)", h_err < 0.011, f"max {h_err * 100:.2f} cm")
    check("the UAV camera looks straight down", uav_down)

# ---- the sun -----------------------------------------------------------------
sun = stage.GetPrimAtPath("/World/Lights/Sun")
m = UsdGeom.Xformable(sun).ComputeLocalToWorldTransform(0)
d = m.TransformDir(Gf.Vec3d(0, 0, -1)).GetNormalized()
want = Gf.Vec3d(*manifest["sun"]["towardSunEnu"]).GetNormalized()
check("the sun light shines from the NOAA sun position", (d + want).GetLength() < 1e-3, f"alt {manifest['sun']['altitudeDeg']:.1f}°")

# ---- OpenUSD's own validators (what usdchecker runs) ---------------------------
from pxr import UsdValidation

reg = UsdValidation.ValidationRegistry()
ctx = UsdValidation.ValidationContext(reg.GetOrLoadAllValidators())
found = ctx.Validate(stage)
errs = [f"{e.GetName()}: {e.GetMessage()}" for e in found if e.GetType() == UsdValidation.ValidationErrorType.Error]
warns = {}
for e in found:
    if e.GetType() != UsdValidation.ValidationErrorType.Error:
        warns[e.GetName()] = warns.get(e.GetName(), 0) + 1
check(f"OpenUSD's {len(reg.GetOrLoadAllValidators())} validators report no errors", not errs, errs[:3] or f"warnings by validator: {warns}")

print(json.dumps({"checks": checks, "classes": classes}, ensure_ascii=False))
