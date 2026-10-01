"""
Class and view-depth maps of the exported 양평 stage, rendered by Blender --
the reference half of `npm run synth:compare` (`tools/compare-usd.mjs`).

    blender -b --factory-startup -P tools/blender/usd_labels.py -- \\
        <stage.usda> <out dir> <width> <height> <time code> <camera> [<camera> ...]

Imports the stage (`tools/export-isaac.mjs`), gives every drawn object the
synthetic-capture class id of the prim it came from as its Cycles object
index, and renders each named camera (`/World/Cameras/<view>_<rig>`) once
with one sample and no pixel filter: the Object Index pass is the class map,
the Depth pass the distance along the camera's view axis. Leaf cards are cut
by their alpha like the WebXR label pass is (`pass_alpha_threshold`).

Writes, per camera, `<camera>_class.npy` (uint8) and `<camera>_depth_cm.npy`
(uint16 cm, 0 = no hit), the WebXR batch's own encodings, and `labels.json`
with what it did.
"""

import json
import os
import sys

import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1 :]
stage_path, out_dir, W, H, time_code = argv[0], argv[1], int(argv[2]), int(argv[3]), float(argv[4])
cameras = argv[5:]
os.makedirs(out_dir, exist_ok=True)
manifest = json.load(open(os.path.join(os.path.dirname(stage_path), "manifest.json"), encoding="utf8"))

CLASS = {"void": 0, "terrain": 1, "road": 2, "tree": 3, "undergrowth": 4, "rock": 5, "structure": 6, "range_target": 12, "person": 16, "vehicle": 17, "quadruped_robot": 18}
ACTOR = {"PATROL": 18, "UTIL": 17, "SQD": 16}


def ident(s):
    t = "".join(c if c.isalnum() or c == "_" else "_" for c in s)
    return t if (t[:1].isalpha() or t[:1] == "_") else "_" + t


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.usd_import(filepath=os.path.abspath(stage_path), import_guide=False)
sc = bpy.context.scene
sc.frame_set(int(round(time_code)))

assigned = {}


def tag(obj, cls, why):
    obj.pass_index = cls
    assigned[why] = assigned.get(why, 0) + 1


def descendants(obj):
    for c in obj.children:
        yield c
        yield from descendants(c)


def collection_objects(obj):
    """Objects a geometry-nodes instancer, or an instance collection, puts in the picture."""
    out = []
    for m in obj.modifiers:
        if m.type == "NODES" and m.node_group:
            for n in m.node_group.nodes:
                for i in n.inputs:
                    if i.bl_idname == "NodeSocketCollection" and i.default_value:
                        out += list(i.default_value.all_objects)
                    if i.bl_idname == "NodeSocketObject" and i.default_value:
                        out.append(i.default_value)
    if obj.instance_type == "COLLECTION" and obj.instance_collection:
        out += list(obj.instance_collection.all_objects)
    # An instanceable prototype imports as an empty that instances the
    # prototype's own collection, and the meshes hang under that: follow it
    # all the way down (Cycles takes the index of the innermost object).
    seen, todo = [], list(out)
    while todo:
        p = todo.pop()
        if p in seen:
            continue
        seen.append(p)
        todo += list(descendants(p))
        if p.instance_type == "COLLECTION" and p.instance_collection:
            todo += list(p.instance_collection.all_objects)
    return seen


# Nothing is labelled until it is claimed: an unknown mesh renders as void
# and shows up in the comparison as a disagreement, not as a silent guess.
for o in bpy.data.objects:
    o.pass_index = 0
inst_class = {ident(k): CLASS.get(v["class"], 6) for k, v in manifest["instancers"].items()}
for o in sc.objects:
    root = o.parent.name if o.parent else ""
    if o.type == "POINTCLOUD" and o.name in inst_class:
        # Geometry-nodes instances render with their instancer's index.
        tag(o, inst_class[o.name], "instancer:" + o.name)
        for p in collection_objects(o):
            tag(p, inst_class[o.name], "instancer:" + o.name)
    elif o.name in ("Terrain", "Road") and o.type == "MESH":
        tag(o, CLASS["terrain" if o.name == "Terrain" else "road"], "ground")
    elif o.name == "Range":
        for d in descendants(o):
            tag(d, CLASS["range_target"], "range")
            for p in collection_objects(d):
                tag(p, CLASS["range_target"], "range")
    elif root == "Actors":
        cls = next((v for k, v in ACTOR.items() if o.name.startswith(k)), 6)
        for d in [o, *descendants(o)]:
            tag(d, cls, "actor")
            for p in collection_objects(d):
                tag(p, cls, "actor")
    elif o.name == "Colliders":
        for d in [o, *descendants(o)]:
            d.hide_render = True

try:
    sc.render.engine = "CYCLES"
except TypeError as e:
    raise SystemExit(f"Cycles is needed for the index pass: {e}")
sc.cycles.samples = 1
sc.cycles.use_denoising = False
sc.cycles.device = "CPU"
sc.render.filter_size = 0.01
sc.render.resolution_x, sc.render.resolution_y = W, H
sc.render.resolution_percentage = 100
vl = sc.view_layers[0]
vl.use_pass_z = True
vl.use_pass_object_index = True
vl.pass_alpha_threshold = 0.5
s = sc.render.image_settings
if hasattr(s, "media_type"):
    s.media_type = "MULTI_LAYER_IMAGE"
s.file_format = "OPEN_EXR_MULTILAYER"

import OpenImageIO as oiio  # noqa: E402  (bundled with Blender)


def read_pass(path, suffix):
    inp = oiio.ImageInput.open(path)
    i = 0
    while inp.seek_subimage(i, 0):
        names = list(inp.spec().channelnames)
        if any(n.endswith(suffix) for n in names):
            px = inp.read_image(i, 0, 0, len(names), "float")
            inp.close()
            return np.asarray(px).reshape(H, W, len(names))[..., 0]
        i += 1
    inp.close()
    raise SystemExit(f"{suffix} not in {path}")


done = []
for cam in cameras:
    obj = bpy.data.objects.get(cam)
    if not obj or obj.type != "CAMERA":
        print(f"[usd-labels] no camera {cam}", flush=True)
        continue
    sc.camera = obj
    exr = os.path.join(out_dir, f"{cam}.exr")
    sc.render.filepath = exr
    bpy.ops.render.render(write_still=True)
    idx = read_pass(exr, "Object Index.X")
    z = read_pass(exr, "Depth.Z")
    cls = np.rint(idx).astype(np.uint8)
    ok = np.isfinite(z) & (z > 0) & (z < 655)
    depth = np.zeros(z.shape, dtype=np.uint16)
    depth[ok] = np.rint(z[ok] * 100).astype(np.uint16)
    np.save(os.path.join(out_dir, f"{cam}_class.npy"), cls)
    np.save(os.path.join(out_dir, f"{cam}_depth_cm.npy"), depth)
    os.remove(exr)
    done.append(cam)
    print(f"[usd-labels] {cam}", flush=True)

json.dump({"stage": os.path.abspath(stage_path), "width": W, "height": H, "time_code": time_code, "cameras": done, "assigned": assigned}, open(os.path.join(out_dir, "labels.json"), "w"), indent=1)
