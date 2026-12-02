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
import { loadSample } from './actions';
import { installTestApi } from './testApi';
import { startEditorAudio } from './audio/editorAudio';

const ExportDialog = lazy(() => import('./ui/ExportDialog'));
const AiDialog = lazy(() => import('./ui/AiDialog'));

export function App() {
  useEngineSync();
  useShortcuts();
  const exportOpen = useUI((s) => s.exportOpen);
  const aiOpen = useUI((s) => s.aiOpen);

  useEffect(() => {
    let stop: (() => void) | undefined;
    (async () => {
      const params = new URLSearchParams(location.search);
      const fresh = params.has('fresh');
      const restored = !fresh && (await restoreAutosave());
      if (!restored) await loadSample('handheld', true);
      stop = startAutosave();
      if (!fresh && !localStorage.getItem('facecast.onboarded')) {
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
      <div className="main">
        <LeftPanel />
        <div className="center">
          <Viewer />
          <ViewportHUD />
        </div>
        <Inspector />
      </div>
      <Timeline />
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
