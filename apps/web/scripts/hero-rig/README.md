# Hero rig

`build_rig.py` builds `apps/web/public/models/horse-rider.glb`, the model behind the homepage hero (`src/components/hero/horseScene.ts`).

The model combines two models by Quaternius, both CC0 1.0 and both from poly.pizza:

- **Horse**: <https://poly.pizza/m/qvTrSG9pZF>. Only the mesh and its armature are used, not its game animations.
- **Rider**: "Man", <https://poly.pizza/m/HMnuH5geEG>.

What the script does:

1. Seats the man on the horse's back.
2. Animates the horse procedurally, from how horses move:
   - The horse gallops in on a transverse gallop with the right lead. When the rider takes up the reins it brakes through one last stride, plants its hind legs and rears straight from the gallop, striking out with its forelegs. It lands and departs, a canter opening out into the gallop.
   - Each foot stays planted while it bears weight, and the legs reach the hooves by IK.
   - The trunk, neck and tail follow from the leg loads.

   The script then poses the rider and bakes one clip per armature at 48 fps.
3. Adds `Tack_*` empties on the horse's head and back; the page draws the bridle, the saddle and the reins through them. It also adds a `Progress` empty that records how far the horse has travelled. The clip itself stays in place, and the page moves the horse by `Progress`, so the hooves do not slide.
4. Exports only what the page uses: positions, skin weights, material names and the animations.

## Rebuild

1. Download both GLBs from the pages above.
2. Run the script with Blender 5.2 (from the repo root):

   ```bash
   blender -b --factory-startup -P apps/web/scripts/hero-rig/build_rig.py -- horse.glb man.glb apps/web/public/models/horse-rider.glb
   ```

   Add `--sheet <dir>` to also render contact sheets of the gallop and of the whole clip.

   Pass absolute paths.

## After a rebuild

The script prints each hoof's ground contacts, the IK error, and the clip markers. Copy the markers into `horseScene.ts`:

- `CLIP` must match the printed markers (`pull`, `up`, `peak`, `hold`, `land`). The page times its slow motion, rein tension, camera moves and text reveal from them.
- `GALLOP_PERIOD` must match one gallop stride. The page repeats the first and last strides to lengthen the approach and the exit.
