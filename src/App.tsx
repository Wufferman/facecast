import { useAgent } from './agent/bridge';
import { lazy, Suspense, useEffect } from 'react';
import { TopBar } from './ui/TopBar';
import { LeftPanel } from './ui/LeftPanel';
import { Inspector } from './ui/Inspector';
import { Timeline } from './ui/Timeline';
import { Viewer } from './three/Viewer';
import { DropZone, HelpDialog, Toasts, ViewportHUD, useShortcuts } from './ui/Overlays';
import { useEngineSync } from './three/useEngineSync';
import { useUI } from './state/ui';
import { startAutosave, restoreAutosave } from './state/autosave';
import { EXAMPLE_PROJECTS, loadSample, openExampleProject } from './actions';
import { installTestApi } from './testApi';
import { startEditorAudio } from './audio/editorAudio';
import { Dockable } from './ui/popout';
import { restoreHistory, startHistory } from './state/history';
import { useDoc } from './state/store';
import { engine } from './three/engine';

engine.onFontError = (name) => useUI.getState().toast(`The font ${name} can't be used: the file is damaged or not a font. Text falls back to the built-in font.`, 'error');

const ExportDialog = lazy(() => import('./ui/ExportDialog'));
const AiDialog = lazy(() => import('./ui/AiDialog'));

export function App() {
  useEngineSync();
  useShortcuts();
  const exportOpen = useUI((s) => s.exportOpen);
  const aiOpen = useUI((s) => s.aiOpen);
  const popouts = useUI((s) => s.popouts);

  useEffect(() => {
    let stop: (() => void) | undefined;
    (async () => {
      const params = new URLSearchParams(location.search);
      const fresh = params.has('fresh');
      startHistory();
      const restored = !fresh && (await restoreAutosave());
      if (!restored) await loadSample('handheld', true);
      // The history of the restored project, if it was saved with it.
      else await restoreHistory(useDoc.getState().doc);
      stop = startAutosave();
      // ?example=<file> opens one of the shipped example projects (links from the example pages).
      const example = EXAMPLE_PROJECTS.find((e) => e.file === params.get('example'));
      if (example) {
        await openExampleProject(example.file);
        params.delete('example');
        history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
      }
      // Not when an agent opened the editor: the person is working through the agent.
      if (!fresh && useAgent.getState().status === 'off' && !localStorage.getItem('facecast.onboarded')) {
        useUI.getState().set({ helpOpen: true });
        localStorage.setItem('facecast.onboarded', '1');
      }
    })();
    installTestApi();
    const stopAudio = startEditorAudio();
    return () => {
      stop?.();
      stopAudio();
    };
  }, []);

  return (
    <div className="app">
      <TopBar />
      <div className={`main${popouts.includes('left') ? ' no-left' : ''}${popouts.includes('inspector') ? ' no-right' : ''}`}>
        <Dockable id="left">
          <LeftPanel />
        </Dockable>
        <div className="center">
          <Viewer />
          <ViewportHUD />
        </div>
        <Dockable id="inspector">
          <Inspector />
        </Dockable>
      </div>
      <Dockable id="timeline">
        <Timeline />
      </Dockable>
      {exportOpen && (
        <Suspense fallback={null}>
          <ExportDialog />
        </Suspense>
      )}
      {aiOpen && (
        <Suspense fallback={null}>
          <AiDialog />
        </Suspense>
      )}
      <HelpDialog />
      <DropZone />
      <Toasts />
    </div>
  );
}
