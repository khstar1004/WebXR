# Model overrides

Every prop in the hall is generated procedurally, so the app runs with this
folder empty. To replace any prop with your own Blender model:

1. Export a `.glb` into this folder.
2. Add it to `manifest.json`:

```json
{
  "radio": "radio.glb",
  "ugv": "ugv.glb",
  "gear_helmet": "helmet.glb"
}
```

Anything not listed keeps its procedural version, so you can migrate one prop
at a time and always have a runnable build.

## Naming convention inside the GLB

The task logic binds to named objects, not to geometry, so an authored model
only has to expose the same names:

| Blender object name | Becomes | Used for |
| --- | --- | --- |
| Empty `anchor_<name>` | `userData.anchors.<name>` | snap zones, sockets |
| Empty `anchor_slot0`, `anchor_slot1`, ... | `userData.anchors.slots[]` | racks, vest pouches |
| Empty `anchor_port_<kind>` | `userData.anchors.ports.<kind>` | sensor mast patch panel |
| Empty `anchor_surface` | `userData.surfaceY` | working height |
| Object `part_<name>` | `userData.parts.<name>` | knobs, lamps, buttons, lids |
| Object `part_top` | `userData.top` | the surface dropped items rest on |

## Anchors each task expects

| Override id | Anchors | Parts |
| --- | --- | --- |
| `radio` | `battery`, `antenna` | `knob`, `button`, `lamp`, `display` |
| `ugv` | `bay` | `lid`, `status`, `bayFloor` |
| `sensorMast` | `port_power`, `port_data`, `port_antenna`, `port_ground` | `status` |
| `genset` | `filterBay`, `panelMount` | `bolts` (see note), `gauge` |
| `commsRack` | `slot0`..`slot3` | `readout` |
| `vestRig` | `slot0`..`slot3` | — |
| `workbench`, `toolCart`, `crate` | `surface` (optional) | `top` |

Note: `genset.parts.bolts` must be an array; author them as `part_bolts` only if
you also adapt `t07_maintenance.js`, otherwise keep the generator procedural.

## Scale and orientation

Models are used in metres, Y-up, and are placed with their **origin at the
base** (except line cards and batteries, which are centred). Face the operator
along **+Z**.
