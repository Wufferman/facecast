import { create } from 'zustand';
import type { SurfacePart } from '../types';
import type { FloodMode } from '../core/meshGraph';

export type ExportTab = 'movie' | 'image' | 'gif' | '3d' | 'project';

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success';
  text: string;
}

/** Panels that can move into their own browser window. */
export type PanelId = 'left' | 'inspector' | 'timeline';

interface UIState {
  /** Panels currently shown in their own window (see ui/popout.tsx). */
  popouts: PanelId[];
  selection: SurfacePart[];
  tolerance: number;
  floodMode: FloodMode;
  selectMode: boolean;
  selectedSurfaceId: string | null;
  selectedLayerId: string | null;
  cameraFollow: boolean;
  selectedCameraKey: string | null;
  selectedScene: string | null;
  selectedObjectId: string | null;
  /** Part material open in the Materials panel. */
  selectedMaterialId: string | null;
  /** Rig open in the Motion panel. */
  selectedRigId: string | null;
  /** Handle shown on the selected object in the viewport. */
  gizmoMode: 'translate' | 'rotate' | 'scale';
  /** Floor grid in the viewport (with several objects). */
  showGrid: boolean;
  /** Move/rotate handles snap to the grid (0.05) and 15° steps. */
  snap: boolean;
  /** Dragging an object records keyframes at the playhead. */
  autoKey: boolean;
  /** Mutes the soundtrack in the editor (doesn't change the project). */
  audioMuted: boolean;
  exportOpen: ExportTab | null;
  helpOpen: boolean;
  aiOpen: boolean;
  /** The Guide (a brief for agents) is open. */
  guideOpen: boolean;
  loading: string | null;
  toasts: Toast[];
  hoverInfo: string | null;
  perfHud: boolean;
  set(patch: Partial<UIState>): void;
  setSelection(parts: SurfacePart[]): void;
  selectSurface(id: string | null, layerId?: string | null): void;
  toast(text: string, kind?: Toast['kind']): void;
  dismiss(id: number): void;
}

let toastId = 0;

export const useUI = create<UIState>((set, get) => ({
  selection: [],
  tolerance: 12,
  floodMode: 'seed',
  selectMode: true,
  selectedSurfaceId: null,
  selectedLayerId: null,
  cameraFollow: true,
  selectedCameraKey: null,
  selectedScene: null,
  selectedObjectId: null,
  selectedMaterialId: null,
  selectedRigId: null,
  gizmoMode: 'translate',
  showGrid: true,
  snap: false,
  autoKey: false,
  audioMuted: false,
  exportOpen: null,
  helpOpen: false,
  aiOpen: false,
  guideOpen: false,
  loading: null,
  toasts: [],
  popouts: [],
  hoverInfo: null,
  perfHud: typeof location !== 'undefined' && new URLSearchParams(location.search).has('perf'),
  set: (patch) => set(patch),
  setSelection: (selection) => set({ selection }),
  selectSurface: (id, layerId = null) => set({ selectedSurfaceId: id, selectedLayerId: layerId }),
  toast: (text, kind = 'info') => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, kind, text }] });
    setTimeout(() => get().dismiss(id), kind === 'error' ? 7000 : 3500);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export function selectionCount(parts: SurfacePart[]): number {
  return parts.reduce((s, p) => s + p.triangles.length, 0);
}
