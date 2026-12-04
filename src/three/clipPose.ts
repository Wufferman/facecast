import * as THREE from 'three';

const targets = new WeakMap<THREE.AnimationClip, WeakMap<THREE.Object3D, THREE.Object3D[]>>();

/** The nodes a clip animates under root (resolved once per clip and root). */
function animatedNodes(root: THREE.Object3D, clip: THREE.AnimationClip): THREE.Object3D[] {
  let byRoot = targets.get(clip);
  if (!byRoot) targets.set(clip, (byRoot = new WeakMap()));
  let nodes = byRoot.get(root);
  if (nodes) return nodes;
  const set = new Set<THREE.Object3D>();
  for (const track of clip.tracks) {
    const { nodeName } = THREE.PropertyBinding.parseTrackName(track.name);
    const node = THREE.PropertyBinding.findNode(root, nodeName) as THREE.Object3D | null;
    if (node) set.add(node);
  }
  nodes = [...set];
  byRoot.set(root, nodes);
  return nodes;
}

const mix = (h: number, v: number) => (Math.imul(h, 31) + Math.round(v * 1e4)) | 0;

/**
 * A number that changes when the pose a clip puts the model in changes. Clips often hold
 * still for most of their length (a lid that opens, then stays open): while the pose is the
 * same, the shadow doesn't need redrawing, so it is keyed on this instead of on the time.
 */
export function clipPoseKey(root: THREE.Object3D, clip: THREE.AnimationClip): number {
  let h = 17;
  for (const n of animatedNodes(root, clip)) {
    const { position: p, quaternion: q, scale: s } = n;
    h = mix(mix(mix(h, p.x), p.y), p.z);
    h = mix(mix(mix(mix(h, q.x), q.y), q.z), q.w);
    h = mix(mix(mix(h, s.x), s.y), s.z);
    h = mix(h, n.visible ? 1 : 0);
    const m = (n as THREE.Mesh).morphTargetInfluences;
    if (m) for (const v of m) h = mix(h, v);
  }
  return h;
}
