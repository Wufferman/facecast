import type { MeshInfo } from './setup';

/**
 * The model's parts as a text table, one line per part: an agent reads it as easily as JSON,
 * and without a key name and brackets repeated on every part it is ~40 % fewer tokens.
 */
export function partsTable(meshes: MeshInfo[]): string {
  // The file's own material (name and colour) and the part material applied, when there are any.
  const files = meshes.some((m) => m.fileMaterial);
  const mats = meshes.some((m) => m.material);
  const head = `name | triangles | center x y z | size x y z | facing (% of area)${files ? ' | file material' : ''}${mats ? ' | material' : ''}`;
  const rows = meshes.map((m) =>
    [
      m.name,
      m.triangles,
      m.center.join(' '),
      m.size.join(' '),
      Object.entries(m.facing)
        .map(([k, v]) => `${k} ${Math.round((v ?? 0) * 100)}`)
        .join(' '),
      ...(files ? [m.fileMaterial ?? '—'] : []),
      ...(mats ? [m.material ?? ''] : []),
    ].join(' | ') + (m.internal ? ' | internal (hidden inside)' : ''),
  );
  return [head, ...rows].join('\n');
}
