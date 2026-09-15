import { registerModel } from './props.js';

/**
 * Optional GLB overrides.
 *
 * Every prop in this hall has a procedural fallback, so the app runs with no
 * assets at all. Drop your own models in `public/models/` and list them in
 * `public/models/manifest.json` to replace any of them one at a time:
 *
 *   { "radio": "radio.glb", "ugv": "ugv.glb" }
 *
 * Naming convention inside the GLB (see public/models/README.md):
 *   Empty  named `anchor_<name>`  -> becomes userData.anchors[<name>]
 *   Object named `part_<name>`    -> becomes userData.parts[<name>]
 *
 * so a Blender-authored radio can expose the same battery bay, antenna port,
 * knob and lamp the procedural one does, and the task code does not change.
 */

// Absolute: the smoke pages are served from /dev/, and a relative path from
// there found no manifest and silently built the procedural hall.
const MANIFEST_URL = '/models/manifest.json';

export async function preloadModels() {
  let manifest;
  try {
    const res = await fetch(MANIFEST_URL, { cache: 'no-cache' });
    if (!res.ok) return { loaded: 0, skipped: 'no manifest' };
    manifest = await res.json();
  } catch {
    return { loaded: 0, skipped: 'no manifest' };
  }

  const entries = Object.entries(manifest || {});
  if (!entries.length) return { loaded: 0 };

  // Loaded on demand so an asset-free build does not ship the GLTF parser.
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const results = await Promise.all(
    entries.map(async ([id, file]) => {
      try {
        const gltf = await loader.loadAsync(`/models/${file}`);
        const root = gltf.scene;
        root.traverse((o) => {
          if (o.isMesh) o.castShadow = o.receiveShadow = true;
        });
        registerModel(id, root);
        return id;
      } catch (e) {
        console.warn(`[assets] ${id} (${file}) failed, using procedural fallback`, e);
        return null;
      }
    }),
  );

  const loaded = results.filter(Boolean);
  if (loaded.length) console.info('[assets] GLB overrides active:', loaded.join(', '));
  return { loaded: loaded.length, ids: loaded };
}
