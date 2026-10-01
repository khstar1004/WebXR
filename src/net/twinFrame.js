/**
 * The 양평 field's metres, in the operations console's gateway frame.
 *
 * WebXR stands in the twin's raw block (`frame: "mapled"`, about 193 m across:
 * x east, y up, z south). The console does not: its map is the twin's area of
 * operations, the nine z15 basemap tiles, 2 909.75 m across
 * (`app/site-profiles.ts` yangpyeong `metersAcross`), onto which it lays that
 * same block as a **scale model** -- both axes and the elevations multiplied
 * by one factor (`createTerrainField(source, scale)` in the twin). A simulator
 * on its gateway reports ENU metres from the map centre in *that* frame
 * (`gateway/adapters/mujoco-adapter.ts`, `simPoseToScene`), so a pose leaving
 * here is scaled about the block's centre by S = metersAcross / block width.
 *
 * Heading: WebXR yaw is measured from +z toward +x (forward = sin yaw, cos
 * yaw); ENU yaw is counter-clockwise from east; both turn the same way, so
 * the conversion is an offset. Speed scales with S; a yaw rate does not.
 *
 * Pure module.
 */

export const AO_METERS_ACROSS = 2909.7497575957941;

/**
 * The block's frame from `terrain.json` bounds. The twin's own factor is
 * `analysisScaleFor` (`app/site-terrain.ts`): AO width / block width; the AO
 * is three tiles each way, so north takes AO depth / block depth -- the block
 * is 192.97 x 192.88 m, and one factor would drift the far edge 1.3 m.
 */
export function twinFrame(bounds, metersAcross = AO_METERS_ACROSS, metersDeep = AO_METERS_ACROSS) {
  const width = bounds.maxX - bounds.minX;
  const depth = bounds.maxZ - bounds.minZ;
  return {
    cx: (bounds.minX + bounds.maxX) / 2,
    cz: (bounds.minZ + bounds.maxZ) / 2,
    scale: metersAcross / width,
    scaleNorth: metersDeep / depth,
  };
}

/** A WebXR pose (x, y, z, heading yaw from +z toward +x) to gateway ENU. */
export function toEnu(f, { x, y = 0, z, yaw = 0, speed = 0, yawRate = 0 }) {
  return {
    x: Math.round((x - f.cx) * f.scale * 1000) / 1000,
    y: Math.round(-(z - f.cz) * (f.scaleNorth ?? f.scale) * 1000) / 1000,
    z: Math.round(y * f.scale * 1000) / 1000,
    yaw: Math.round(Math.atan2(-Math.cos(yaw), Math.sin(yaw)) * 1e5) / 1e5,
    v: Math.round(speed * f.scale * 1000) / 1000,
    // Both turn the same way seen from above: WebXR's heading grows from
    // south toward east, ENU's from east toward north -- each counter-clockwise
    // -- so a rate carries over unchanged (heading 0 -> ENU -pi/2, pi/2 -> 0).
    w: Math.round(yawRate * 1e4) / 1e4,
  };
}

/** Gateway ENU back to the WebXR frame, for a console waypoint. */
export function fromEnu(f, { x, y }) {
  return { x: f.cx + x / f.scale, z: f.cz - y / (f.scaleNorth ?? f.scale) };
}
