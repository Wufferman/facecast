/**
 * What a connected agent is doing right now, for the "Agent is editing…" / "Agent done"
 * badge in the viewport. A run of commands close together counts as one editing session.
 */
import { create } from 'zustand';
import { useDoc } from '../state/store';

export type AgentPhase = 'idle' | 'working' | 'done';

interface ActivityState {
  phase: AgentPhase;
  /** What the running command does, e.g. "Moving Watch". */
  label: string;
  /** Commands in this session that changed the project. */
  changes: number;
  /** Undo steps the session added (0 when the user edited meanwhile, so undo is not offered). */
  undoSteps: number;
}

export const useAgentActivity = create<ActivityState>(() => ({
  phase: 'idle',
  label: '',
  changes: 0,
  undoSteps: 0,
}));

/** Quiet time after the last command before the session counts as done. */
export const DONE_AFTER_MS = 2500;
const HIDE_AFTER_MS = 6000;

let running = 0;
let pastAtStart = 0;
let lastDoc: unknown = null;
let userTouched = false;
let doneTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

const pastLength = () => useDoc.temporal.getState().pastStates.length;

const LABELS: Record<string, string> = {
  get_scene: 'Reading the project',
  get_reference: 'Reading the reference',
  brief: 'Reading the Guide',
  undo_group: 'Grouping changes',
  apply_setup: 'Applying a setup',
  render_frame: 'Taking a look',
  inspect: 'Measuring the layout',
  export_media: 'Exporting',
  export_stills: 'Exporting stills',
  cancel_export: 'Stopping the export',
  export_captions: 'Exporting subtitles',
  set_playhead: 'Moving the playhead',
  set_object: 'Moving an object',
  add_sample: 'Adding a sample',
  animate_insertion: 'Animating an object',
  camera_move: 'Adding a camera move',
  import_file: 'Opening a file',
  animate_explode: 'Animating an exploded view',
  read_project: 'Reading another project',
  copy_surface: 'Copying layers from another project',
  transform_layers: 'Moving layers',
  place_on_mesh: 'Placing on a Surface',
  add_font: 'Adding a font',
  save_project: 'Saving the project',
  export_html: 'Exporting a viewer',
  undo: 'Undoing',
  get_history: 'Reading the history',
  revert_change: 'Taking back a change',
};

export function commandLabel(method: string, params: Record<string, unknown>): string {
  const base = LABELS[method] ?? method.replace(/_/g, ' ');
  const what = typeof params.object === 'string' ? params.object : typeof params.name === 'string' ? params.name : '';
  if (method === 'set_object' && what) return `Moving ${what}`;
  if (method === 'animate_insertion' && what) return `Animating ${what}`;
  if (method === 'import_file' && what) return `Opening ${what}`;
  return base;
}

export function beginCommand(label: string) {
  clearTimeout(doneTimer);
  clearTimeout(hideTimer);
  const s = useAgentActivity.getState();
  if (s.phase !== 'working') {
    pastAtStart = pastLength();
    userTouched = false;
    lastDoc = useDoc.getState().doc;
    useAgentActivity.setState({
      phase: 'working',
      label,
      changes: 0,
      undoSteps: 0,
    });
  } else {
    // The user edited between two of the agent's commands: undoing "the agent's changes" would
    // take theirs too.
    if (lastDoc !== useDoc.getState().doc) userTouched = true;
    useAgentActivity.setState({ label });
  }
  running++;
}

export function endCommand(changed: boolean) {
  running = Math.max(0, running - 1);
  lastDoc = useDoc.getState().doc;
  if (changed) useAgentActivity.setState((s) => ({ changes: s.changes + 1 }));
  if (running) return;
  doneTimer = setTimeout(finish, DONE_AFTER_MS);
}

function finish() {
  if (running) return;
  const touched = userTouched || lastDoc !== useDoc.getState().doc;
  const undoSteps = touched ? 0 : Math.max(0, pastLength() - pastAtStart);
  useAgentActivity.setState({ phase: 'done', label: '', undoSteps });
  hideTimer = setTimeout(hideDone, HIDE_AFTER_MS);
}

export function hideDone() {
  clearTimeout(hideTimer);
  if (useAgentActivity.getState().phase === 'done') useAgentActivity.setState({ phase: 'idle' });
}

/** Takes back everything the last agent session changed (offered only when that is safe). */
export function undoAgentSession() {
  const { undoSteps, phase } = useAgentActivity.getState();
  if (phase !== 'done' || !undoSteps) return;
  if (lastDoc !== useDoc.getState().doc) {
    useAgentActivity.setState({ undoSteps: 0 });
    return;
  }
  useDoc.temporal.getState().undo(undoSteps);
  useAgentActivity.setState({ phase: 'idle', undoSteps: 0, changes: 0 });
}
