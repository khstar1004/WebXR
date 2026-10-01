"""
Synthetic perception data from the exported 양평 stage, inside Isaac Sim.

    # Isaac Sim's own interpreter (python.bat on Windows, python.sh on Linux)
    python.sh tools/isaac/replicator_yangpyeong.py \\
        --stage dist/isaac/yangpyeong/yangpyeong.usda --out dataset-isaac \\
        [--rigs eye,quadruped,humanoid,uav] [--views bay01,rnd008] [--times 0,30,60]

The stage must have been exported with its cameras
(`npm run actors:tracks`, then `npm run export:isaac -- --actors dist/isaac/actors`).
Each camera under /World/Cameras is one WebXR batch viewpoint and rig, placed
as `SyntheticCapture` places it. For every chosen camera and every field time
(seconds into the recorded actor run) this renders with Replicator and writes
RGB, view depth, class and instance ids in the WebXR batch's own layout
(`yangpyeong_synth.py`). Isaac and WebXR samples of the same view and rig then
line up, so the WebXR set can be checked against a path-traced render of the
same twin, or the two can be mixed.

The labels are the stage's own: the exporter tags every drawn prim with the
synthetic-capture class in both semantics schemas, so nothing here maps names.

Written against Isaac Sim 4.5 / 5.x (`isaacsim` package, `omni.replicator.core`).
Not run on the machine it was written on -- there is no Isaac Sim there. The
pure parts are tested; this file's Isaac calls are not.
"""

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from yangpyeong_synth import CLASSES, depth_to_cm, intrinsics, remap_semantic, sample_meta, stage_to_mapled_pose  # noqa: E402


def parse_args(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--stage", required=True)
    p.add_argument("--out", default="dataset-isaac")
    p.add_argument("--rigs", default="eye,quadruped,humanoid,uav")
    p.add_argument("--views", default="", help="comma list of view ids; empty = all")
    p.add_argument("--times", default="0", help="field seconds into the actor run, comma list")
    p.add_argument("--subframes", type=int, default=8, help="RTX subframes per capture (more = cleaner path tracing)")
    p.add_argument("--headless", action="store_true", default=True)
    return p.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    try:
        from isaacsim import SimulationApp  # 4.5+
    except ImportError:  # 4.x before the rename
        from omni.isaac.kit import SimulationApp
    app = SimulationApp({"headless": args.headless})

    import numpy as np
    import omni.replicator.core as rep
    import omni.timeline
    import omni.usd
    from PIL import Image
    from pxr import UsdGeom

    ctx = omni.usd.get_context()
    ctx.open_stage(os.path.abspath(args.stage))
    while ctx.get_stage_loading_status()[2] > 0:
        app.update()
    stage = ctx.get_stage()
    frame = dict(stage.GetRootLayer().customLayerData.get("webxr:twinFrame", {}))
    if not frame:
        raise SystemExit("not a stage from tools/export-isaac.mjs (no webxr:twinFrame)")
    tps = stage.GetTimeCodesPerSecond()

    rigs = set(filter(None, args.rigs.split(",")))
    views = set(filter(None, args.views.split(",")))
    cams = []
    root = stage.GetPrimAtPath("/World/Cameras")
    if not root:
        raise SystemExit("the stage has no /World/Cameras: export it with --actors <dir with viewpoints.json>")
    for prim in root.GetChildren():
        rig, view = prim.GetAttribute("webxr:rig").Get(), prim.GetAttribute("webxr:view").Get()
        if rig in rigs and (not views or view in views):
            cams.append((prim, view, rig))
    if not cams:
        raise SystemExit("no camera matches --rigs/--views")

    os.makedirs(os.path.join(args.out, "meta"), exist_ok=True)
    rows = []
    timeline = omni.timeline.get_timeline_interface()
    rep.orchestrator.set_capture_on_play(False)
    for t in [float(x) for x in args.times.split(",")]:
        timeline.set_current_time(t)
        app.update()
        cond = f"isaac_t{int(round(t * 10)):05d}"
        os.makedirs(os.path.join(args.out, "samples", cond), exist_ok=True)
        for prim, view, rig in cams:
            W = prim.GetAttribute("webxr:width").Get()
            H = prim.GetAttribute("webxr:height").Get()
            rp = rep.create.render_product(str(prim.GetPath()), (W, H))
            ann = {
                "rgb": rep.AnnotatorRegistry.get_annotator("rgb"),
                "depth": rep.AnnotatorRegistry.get_annotator("distance_to_image_plane"),
                "sem": rep.AnnotatorRegistry.get_annotator("semantic_segmentation", init_params={"colorize": False}),
                "inst": rep.AnnotatorRegistry.get_annotator("instance_id_segmentation", init_params={"colorize": False}),
            }
            for a in ann.values():
                a.attach([rp])
            rep.orchestrator.step(rt_subframes=args.subframes, delta_time=0.0)
            rgb = np.asarray(ann["rgb"].get_data())[..., :3]
            depth = depth_to_cm(ann["depth"].get_data())
            sem = ann["sem"].get_data()
            cls = remap_semantic(np.asarray(sem["data"]), sem["info"]["idToLabels"])
            ins = ann["inst"].get_data()
            inst = np.asarray(ins["data"]).astype(np.uint16)
            for a in ann.values():
                a.detach([rp])
            rp.destroy()

            base = os.path.join("samples", cond, f"{view}_{rig}")
            Image.fromarray(rgb.astype(np.uint8)).save(os.path.join(args.out, base + "_rgb.png"))
            np.save(os.path.join(args.out, base + "_depth_cm.npy"), depth)
            np.save(os.path.join(args.out, base + "_class.npy"), cls)
            np.save(os.path.join(args.out, base + "_instance.npy"), inst)
            with open(os.path.join(args.out, base + "_instance.json"), "w", encoding="utf8") as f:
                json.dump({str(k): v for k, v in ins["info"].get("idToLabels", {}).items()}, f)

            cam = UsdGeom.Camera(prim)
            xf = UsdGeom.Xformable(prim)
            m = xf.ComputeLocalToWorldTransform(t * tps)
            q = m.ExtractRotationQuat()
            pos, quat = stage_to_mapled_pose(frame, list(m.ExtractTranslation()), (q.GetReal(), *q.GetImaginary()))
            K = intrinsics(cam.GetFocalLengthAttr().Get(), cam.GetHorizontalApertureAttr().Get(), W, H)
            near, far = cam.GetClippingRangeAttr().Get()
            camera = {"model": "pinhole", "convention": "OpenGL (-Z forward, +Y up, +X right); pose is camera-to-world", **K, "near_m": near, "far_m": far, "position": pos, "quaternion": quat}
            meta = sample_meta(sample_id=f"yp-isaac-{cond}-{view}-{rig}", condition={"field_time_s": t, "renderer": "isaac-sim rtx"}, view=view, rig=rig, width=W, height=H, camera=camera, depth_cm=depth, cls=cls)
            meta["files"] = {k: base.replace(os.sep, "/") + f"_{k}.{ext}" for k, ext in (("rgb", "png"), ("depth_cm", "npy"), ("class", "npy"), ("instance", "npy"))}
            rows.append(meta)
            print(f"[replicator] {cond} {view} {rig}  {W}x{H}", flush=True)

    with open(os.path.join(args.out, "meta", "samples.jsonl"), "w", encoding="utf8") as f:
        f.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
    with open(os.path.join(args.out, "meta", "classes.json"), "w", encoding="utf8") as f:
        json.dump([{"id": i, "name": n, "ko": ko} for i, n, ko in CLASSES], f, ensure_ascii=False, indent=2)
    with open(os.path.join(args.out, "meta", "info.json"), "w", encoding="utf8") as f:
        json.dump(
            {
                "source": "양평 digital twin, Isaac Sim stage from tools/export-isaac.mjs",
                "frame": "mapled",
                "stage": os.path.abspath(args.stage),
                "samples": len(rows),
                "channels": {
                    "rgb": "png sRGB as rendered by RTX",
                    "depth_cm": "npy uint16 (H,W) view depth cm, 0 = none",
                    "class": "npy uint8 class id (meta/classes.json)",
                    "instance": "npy uint16 Replicator instance id; <sample>_instance.json maps it to the prim path",
                },
            },
            f,
            ensure_ascii=False,
            indent=2,
        )
    app.close()


if __name__ == "__main__":
    main()
