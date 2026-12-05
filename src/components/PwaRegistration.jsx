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

    navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('TubeLock service worker registration failed:', error);
    });
  }, []);

  return <script dangerouslySetInnerHTML={{ __html: captureInstallPrompt }} />;
}
