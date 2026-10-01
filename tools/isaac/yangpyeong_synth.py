"""
The pure half of `replicator_yangpyeong.py`: everything that turns Isaac Sim
Replicator output into the WebXR synthetic batch's layout, with no `omni`
import, so it runs (and is tested, `dev/isaac-actors-smoke.mjs`) anywhere
numpy is.

A sample written from Isaac sits beside a WebXR one and reads the same:

    samples/<condition>/<view>_<rig>_rgb.png
    samples/<condition>/<view>_<rig>_depth_cm.npy    uint16 cm along -Z, 0 = none
    samples/<condition>/<view>_<rig>_class.npy       uint8, the CLASSES table below
    samples/<condition>/<view>_<rig>_instance.npy    uint16 Replicator instance id
    meta/samples.jsonl, meta/classes.json, meta/info.json

and the camera pose is written in the twin's mapled frame (x east, y up,
z south), OpenGL convention, as `SyntheticCapture` writes it -- so a WebXR
sample and an Isaac sample of the same view and rig can be compared pixel
for pixel.
"""

import math

import numpy as np

# `src/viz/SyntheticCapture.js` CLASSES. Ids are stable: append, never renumber.
CLASSES = [
    (0, "void", "하늘·없음"),
    (1, "terrain", "비포장 지면"),
    (2, "road", "도로"),
    (3, "tree", "수목"),
    (4, "undergrowth", "관목·초본"),
    (5, "rock", "암석"),
    (6, "structure", "시설물"),
    (7, "equipment", "스테이션 장비"),
    (8, "task_object", "과업 물체"),
    (9, "humanoid", "휴머노이드"),
    (10, "operator_hand", "조작자 손"),
    (11, "backdrop", "외곽 배경(추정)"),
    (12, "range_target", "사격 표적"),
    (13, "mud", "진흙"),
    (14, "snow", "적설"),
    (15, "ice", "빙판"),
    (16, "person", "인원"),
    (17, "vehicle", "차량"),
    (18, "quadruped_robot", "사족로봇"),
]
CLASS_ID = {name: i for i, name, _ in CLASSES}

# Stage (Z up, X east, Y north, block centre) <-> mapled (y up, z south).
_SQ = math.sqrt(0.5)


def _qmul(a, b):
    aw, ax, ay, az = a
    bw, bx, by, bz = b
    return (
        aw * bw - ax * bx - ay * by - az * bz,
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
    )


def stage_to_mapled_pose(frame, translate, orient_wxyz):
    """A stage camera pose back to the WebXR sample's: position [x, y, z], quaternion [x, y, z, w]."""
    X, Y, Z = translate
    w, x, y, z = _qmul((_SQ, -_SQ, 0.0, 0.0), orient_wxyz)  # undo the +90 deg about X
    return [X + frame["originMapledX"], Z, frame["originMapledZ"] - Y], [x, y, z, w]


def intrinsics(focal_length, horizontal_aperture, width, height):
    """Pinhole intrinsics of a USD camera rendered at width x height (square pixels, aperture fit to width)."""
    fx = focal_length * width / horizontal_aperture
    return {"fx": fx, "fy": fx, "cx": width / 2, "cy": height / 2}


def remap_semantic(seg, id_to_labels):
    """
    Replicator `semantic_segmentation` ids to CLASSES ids. `id_to_labels`
    maps the annotator's id (str) to {"class": "tree"} (or "tree,foo" when a
    prim carries several); unlabelled and background ids become void.
    """
    lut = np.zeros(int(seg.max()) + 1 if seg.size else 1, dtype=np.uint8)
    for k, v in id_to_labels.items():
        i = int(k)
        if i >= len(lut):
            continue
        names = (v.get("class", "") if isinstance(v, dict) else str(v)).split(",")
        ids = [CLASS_ID[n.strip()] for n in names if n.strip() in CLASS_ID]
        lut[i] = ids[0] if ids else 0
    return lut[seg.astype(np.int64)]


def depth_to_cm(depth_m):
    """`distance_to_image_plane` metres to the WebXR depth channel: uint16 cm, 0 = no hit."""
    d = np.asarray(depth_m, dtype=np.float64)
    ok = np.isfinite(d) & (d > 0) & (d < 655.35)
    out = np.zeros(d.shape, dtype=np.uint16)
    out[ok] = np.round(d[ok] * 100).astype(np.uint16)
    return out


def histogram(cls):
    counts = np.bincount(cls.ravel(), minlength=len(CLASSES))
    return {name: int(counts[i]) for i, name, _ in CLASSES}


def sample_meta(*, sample_id, condition, view, rig, width, height, camera, depth_cm, cls):
    valid = depth_cm > 0
    return {
        "id": sample_id,
        "source": "isaac-sim replicator",
        "condition": condition,
        "view": view,
        "rig": rig,
        "width": width,
        "height": height,
        "camera": camera,
        "depth": {
            "encoding": "uint16 little-endian, centimetres along -Z (view depth), 0 = no hit",
            "valid_px": int(valid.sum()),
            "min_m": float(depth_cm[valid].min()) / 100 if valid.any() else None,
            "max_m": float(depth_cm[valid].max()) / 100 if valid.any() else None,
        },
        "histogram": histogram(cls),
    }
