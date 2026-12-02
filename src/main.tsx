import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline support and instant repeat visits (production builds only; see scripts/sw-plugin.ts).
if (import.meta.env.PROD && 'serviceWorker' in navigator && (!navigator.webdriver || location.search.includes('sw'))) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
  });
}
