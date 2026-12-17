'use client';

import { useEffect } from 'react';

// Capture the browser event before hydration and keep it across route changes.
const captureInstallPrompt = `
  (() => {
    if (window.__tubelockInstall) return;
    const state = window.__tubelockInstall = { prompt: null, installed: false };

    window.addEventListener('beforeinstallprompt', (event) => {
      if (window.location.pathname === '/install') event.preventDefault();
      state.prompt = event;
    });

    window.addEventListener('appinstalled', () => {
      state.prompt = null;
      state.installed = true;
    });
  })();
`;

export default function PwaRegistration() {
  useEffect(() => {
    if (!window.matchMedia('(display-mode: standalone)').matches) return;
    const lockPortrait = () => {
      if (document.fullscreenElement || document.webkitFullscreenElement) return;
      window.screen.orientation?.lock?.('portrait-primary').catch(() => {});
    };

    lockPortrait();
    document.addEventListener('fullscreenchange', lockPortrait);
    document.addEventListener('webkitfullscreenchange', lockPortrait);
    return () => {
      document.removeEventListener('fullscreenchange', lockPortrait);
      document.removeEventListener('webkitfullscreenchange', lockPortrait);
    };
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;

    const worker = navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    worker.catch((error) => {
      console.warn('TubeLock service worker registration failed:', error);
    });

    // Installed PWAs and long-lived tabs can stay open across deployments.
    let lastCheck = Date.now();
    function checkForUpdate() {
      if (document.hidden || !navigator.onLine || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      worker.then(registration => registration.update()).catch(error => {
        console.warn('TubeLock service worker update failed:', error);
      });
    }
    document.addEventListener('visibilitychange', checkForUpdate);
    const timer = window.setInterval(checkForUpdate, 15 * 60_000);
    return () => {
      document.removeEventListener('visibilitychange', checkForUpdate);
      window.clearInterval(timer);
    };
  }, []);

  return <script dangerouslySetInnerHTML={{ __html: captureInstallPrompt }} />;
}
