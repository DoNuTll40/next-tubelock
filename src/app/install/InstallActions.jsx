'use client';

import { Download, Smartphone } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';

const standaloneQuery = '(display-mode: standalone)';

function subscribeToInstallState(onChange) {
  const displayMode = window.matchMedia(standaloneQuery);
  window.addEventListener('beforeinstallprompt', onChange);
  window.addEventListener('appinstalled', onChange);
  displayMode.addEventListener('change', onChange);
  return () => {
    window.removeEventListener('beforeinstallprompt', onChange);
    window.removeEventListener('appinstalled', onChange);
    displayMode.removeEventListener('change', onChange);
  };
}

function getInstallState() {
  const { navigator } = window;
  const install = window.__tubelockInstall;
  if (install?.installed || navigator.standalone || window.matchMedia(standaloneQuery).matches) {
    return 'installed';
  }
  if (install?.prompt) return 'ready';
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  return 'browser';
}

const getServerInstallState = () => 'browser';

export default function InstallActions({ className, statusClassName, iphoneLinkClassName }) {
  const installState = useSyncExternalStore(subscribeToInstallState, getInstallState, getServerInstallState);
  const [outcome, setOutcome] = useState(null);

  async function installApp() {
    const install = window.__tubelockInstall;
    const prompt = install?.prompt;
    if (!prompt) return;

    install.prompt = null;
    setOutcome('prompting');

    try {
      // prompt() must run directly in response to the user's click.
      const result = await prompt.prompt();
      const choice = result ?? await prompt.userChoice;
      setOutcome(choice?.outcome === 'accepted' ? 'accepted' : 'dismissed');
    } catch {
      setOutcome('unavailable');
    }
  }

  const isInstalled = installState === 'installed';
  const isPrompting = outcome === 'prompting';
  const showPromptButton = installState === 'ready' || isPrompting;
  const isAppleMobile = installState === 'ios';
  const status = isInstalled
    ? 'ติดตั้ง TubeLock แล้ว'
    : outcome === 'accepted'
      ? 'ยืนยันการติดตั้ง TubeLock แล้ว'
      : installState !== 'ready' && (outcome === 'dismissed' || outcome === 'unavailable')
        ? 'ยังติดตั้งได้จากเมนูของเบราว์เซอร์'
        : '';

  return (
    <>
      {!isInstalled && outcome !== 'accepted' && (
        showPromptButton ? (
          <button className={className} type="button" onClick={installApp} disabled={isPrompting}>
            <Download aria-hidden="true" size={20} />
            {isPrompting ? 'กำลังเปิดหน้าติดตั้ง…' : 'ติดตั้ง TubeLock'}
          </button>
        ) : (
          <a className={className} href={isAppleMobile ? '#iphone-install' : '#browser-install'}>
            {isAppleMobile
              ? <Smartphone aria-hidden="true" size={20} />
              : <Download aria-hidden="true" size={20} />}
            {isAppleMobile ? 'วิธีติดตั้งบน iPhone / iPad' : 'ดูวิธีติดตั้ง'}
          </a>
        )
      )}
      <p className={status ? statusClassName : undefined} role="status">{status}</p>
      {!isAppleMobile && !isInstalled && outcome !== 'accepted' && (
        <a className={iphoneLinkClassName} href="#iphone-install">วิธีติดตั้งบน iPhone</a>
      )}
    </>
  );
}
