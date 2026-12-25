import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import '@fontsource-variable/gabarito';
import '@fontsource-variable/nunito-sans';
import './styles.css';
import { AppProvider } from './app/context';
import { bootTheme } from './app/themeBoot';
import { App } from './App';

bootTheme();

// Keep installed/open PWA clients fresh after deployments. The service worker
// also reloads controlled pages on activation; this covers browsers where the
// page only receives a controllerchange event.
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloadedForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadedForUpdate) return;
    try {
      const last = Number(sessionStorage.getItem('oppidum_sw_reload_at') || 0);
      if (Date.now() - last < 10_000) return;
      sessionStorage.setItem('oppidum_sw_reload_at', String(Date.now()));
    } catch {
      /* ignore */
    }
    reloadedForUpdate = true;
    window.location.reload();
  });
  const checkForUpdate = () => {
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update().catch(() => {}))
      .catch(() => {});
  };
  window.addEventListener('load', checkForUpdate);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  window.setInterval(checkForUpdate, 60_000);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <App />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>,
);
