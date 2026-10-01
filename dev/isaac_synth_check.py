"""
The Replicator script's pure half (`tools/isaac/yangpyeong_synth.py`) against
what WebXR writes, and the Isaac runner compiled. Needs numpy and pxr; run
by `dev/isaac-actors-smoke.mjs`.

    python dev/isaac_synth_check.py <stage dir> <actors dir>

Prints one JSON object: the checks, each {name, ok, detail}.
"""

import json
import math
import os
import py_compile
import re
import sys

import numpy as np
from pxr import Gf, Usd, UsdGeom

sys.path.insert(0, "tools/isaac")
import yangpyeong_synth as ys  # noqa: E402

stage_dir, actors_dir = sys.argv[1], sys.argv[2]
checks = []


def check(name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})


# The class table is the capture's, id for id.
js = open("src/viz/SyntheticCapture.js", encoding="utf8").read()
js_classes = [(int(i), n) for i, n in re.findall(r"\{ id: (\d+), name: '([a-z_]+)'", js)]
check("the Replicator class table is SyntheticCapture's, id for id", js_classes == [(i, n) for i, n, _ in ys.CLASSES], f"{len(js_classes)} classes")

# Camera poses back to the WebXR frame: what a sample's meta would say.
stage = Usd.Stage.Open(os.path.join(stage_dir, "yangpyeong.usda"))
frame = dict(stage.GetRootLayer().customLayerData["webxr:twinFrame"])
vp = json.load(open(os.path.join(actors_dir, "viewpoints.json"), encoding="utf8"))
pos_err, q_err, f_err, n = 0.0, 0.0, 0.0, 0
for c in vp["cameras"]:
    prim = stage.GetPrimAtPath(f"/World/Cameras/{(c['view'] + '_' + c['rig']).replace('-', '_')}")
    m = UsdGeom.Xformable(prim).ComputeLocalToWorldTransform(0)
    q = m.ExtractRotationQuat()
    pos, quat = ys.stage_to_mapled_pose(frame, list(m.ExtractTranslation()), (q.GetReal(), *q.GetImaginary()))
    # x and z are the WebXR camera's; y differs only by the pads under the bays.
    pos_err = max(pos_err, abs(pos[0] - c["position"][0]), abs(pos[2] - c["position"][2]))
    a, b = np.array(quat), np.array(c["quaternion"])
    q_err = max(q_err, min(np.abs(a - b).max(), np.abs(a + b).max()))
    cam = UsdGeom.Camera(prim)
    W, H = prim.GetAttribute("webxr:width").Get(), prim.GetAttribute("webxr:height").Get()
    K = ys.intrinsics(cam.GetFocalLengthAttr().Get(), cam.GetHorizontalApertureAttr().Get(), W, H)
    fy_webxr = H / 2 / math.tan(math.radians(c["fovDeg"]) / 2)  # SyntheticCapture's fy
    f_err = max(f_err, abs(K["fy"] - fy_webxr) / fy_webxr)
    n += 1
check("an Isaac sample's camera pose reads back as the WebXR sample's (mapled frame)", n > 0 and pos_err < 1e-3 and q_err < 2e-5, f"{n} cameras, {pos_err * 1000:.2f} mm, quaternion {q_err:.1e}")
check("...with the same pinhole focal length in pixels", f_err < 1e-5, f"max rel {f_err:.1e}")

# Annotator output to the batch's channels.
seg = np.array([[0, 1, 2], [3, 4, 9]], dtype=np.uint32)
lut = {"0": {"class": "BACKGROUND"}, "1": {"class": "UNLABELLED"}, "2": {"class": "tree"}, "3": {"class": "road"}, "4": {"class": "quadruped_robot,extra"}, "9": {"class": "person"}}
got = ys.remap_semantic(seg, lut)
check("Replicator semantic ids become class ids (background and unlabelled are void)", got.dtype == np.uint8 and got.tolist() == [[0, 0, 3], [2, 18, 16]], got.tolist())
d = ys.depth_to_cm(np.array([[1.234, np.inf], [0.0, 700.0]]))
check("depth in metres becomes uint16 cm with 0 for no hit", d.dtype == np.uint16 and d.tolist() == [[123, 0], [0, 0]], d.tolist())

# The runner at least compiles (its Isaac calls cannot run here).
try:
    py_compile.compile("tools/isaac/replicator_yangpyeong.py", doraise=True)
    ok, err = True, ""
except py_compile.PyCompileError as e:
    ok, err = False, str(e)
check("the Replicator runner compiles", ok, err)

print(json.dumps({"checks": checks}, ensure_ascii=False))
