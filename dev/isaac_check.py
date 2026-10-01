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
check("the labels are the synthetic-capture classes", set(classes) <= {"terrain", "road", "tree", "undergrowth", "rock", "structure", "range_target"}, sorted(classes))
check("every mesh has a material", not unbound, unbound[:3])
check("every texture a material names is on disk", not missing_tex, sorted(missing_tex)[:3])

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
