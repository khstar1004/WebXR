"""
From the exported 양평 stage to the operations console's map, on the Isaac side.

The stage `tools/export-isaac.mjs` writes is the twin block at true size
(Z up, metres, X east, Y north, origin at the block centre). The console's
map is a scale model of that block over the whole area of operations
(`src/net/twinFrame.js` on the WebXR side), so a pose read off the stage
must be scaled before it is sent to the Simulation Gateway, or a robot that
walked 10 m shows up having moved 66 cm.

In the twin repository's `gateway/isaac_bridge.py`, `IsaacWorld._read_pose`
is marked ADAPT ME; the change there is

    from yangpyeong_frame import frame_from_stage, to_console
    ...
    frame = frame_from_stage(self._stage)            # once, in attach()
    robot.x, robot.y, robot.z, robot.yaw = to_console(frame, x, y, z, yaw)

and the commanded speed the console sends back is in its frame too, so
divide it on the way in: `v_stage = v / frame["scale"]` (a yaw rate needs no
change).

Pure Python apart from `frame_from_stage`, which reads the layer metadata
through `pxr`.
"""

import math


def frame_from_stage(stage):
    """The console frame recorded in the stage's customLayerData."""
    data = stage.GetRootLayer().customLayerData.get("webxr:twinFrame")
    if not data:
        raise ValueError("this stage was not written by tools/export-isaac.mjs (no webxr:twinFrame)")
    return dict(data)


def to_console(frame, x, y, z, yaw):
    """Stage metres and ENU yaw to the console's ENU metres; yaw is unchanged."""
    s = frame["scale"]
    return x * s, y * frame.get("scaleNorth", s), z * s, math.atan2(math.sin(yaw), math.cos(yaw))


def from_console(frame, x, y):
    """A console waypoint (ENU metres) back onto the stage."""
    return x / frame["scale"], y / frame.get("scaleNorth", frame["scale"])
