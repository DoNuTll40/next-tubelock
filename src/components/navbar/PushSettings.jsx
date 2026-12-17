'use client';

import { useEffect, useState } from 'react';
import { BellRing, Smartphone } from 'lucide-react';
import { pushGroups, pushKinds } from '@/lib/pushKinds';

async function deviceRequest(action, subscription, kinds) {
  const response = await fetch('/api/notifications/push', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, subscription, kinds }),
  });
  if (!response.ok) throw new Error('save');
  return response.json();
}

function applicationKey(key) {
  const bytes = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bytes, char => char.charCodeAt(0));
}

async function loadDevice() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { unavailable: 'เบราว์เซอร์นี้ยังใช้ Push ไม่ได้ หากใช้ iPhone หรือ iPad ให้เพิ่ม TubeLock ไปยังหน้าจอโฮม แล้วเปิดจากไอคอนแอป' };
  }
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (!registration?.active) return { unavailable: 'ยังไม่พบ Service Worker ของ TubeLock ลองรีเฟรชแล้วเปิดอีกครั้ง' };
  const subscription = await registration.pushManager.getSubscription();
  const { publicKey, kinds } = await deviceRequest('status', subscription);
  return { registration, subscription, publicKey, kinds };
}

export default function PushSettings() {
  const [device, setDevice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    loadDevice().then(result => { if (active) setDevice(result); })
      .catch(() => { if (active) setDevice({ unavailable: 'โหลดการตั้งค่าไม่ได้ ลองเปิดใหม่อีกครั้ง' }); });
    return () => { active = false; };
  }, []);

  async function save(kinds) {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      let subscription = device.subscription;
      if (kinds?.length) {
        if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
          setProblem('กรุณาอนุญาตการแจ้งเตือนในตั้งค่าเว็บไซต์ของเบราว์เซอร์');
          return;
        }
        if (!device.kinds) {
          // A browser subscription left over from another account must not be reused.
          if (subscription) await subscription.unsubscribe();
          subscription = await device.registration.pushManager.subscribe({
            userVisibleOnly: true, applicationServerKey: applicationKey(device.publicKey),
          });
        }
        try { await deviceRequest('enable', subscription, kinds); }
        catch (error) {
          if (!device.kinds) await subscription.unsubscribe().catch(() => {});
          throw error;
        }
        setDevice({ ...device, subscription, kinds });
      } else {
        await deviceRequest('disable', subscription);
        await subscription.unsubscribe().catch(() => {});
        setDevice({ ...device, subscription: null, kinds: null });
      }
    } catch {
      setProblem('บันทึกไม่สำเร็จ โปรดตรวจสอบสิทธิ์แจ้งเตือนและลองใหม่');
    } finally { setBusy(false); }
  }

  if (!device || device.unavailable) return <p role="status" className="p-5 text-sm">{device?.unavailable || 'กำลังตรวจสอบอุปกรณ์…'}</p>;
  const enabled = Boolean(device.kinds);
  return (
    <div className="min-h-0 overflow-y-auto overscroll-contain p-4 text-sm">
      <button type="button" role="switch" aria-checked={enabled} disabled={busy} onClick={() => save(enabled ? null : pushKinds)}
        className="flex w-full cursor-pointer items-center gap-3 rounded-xl bg-[#ff7a00]/10 p-3 text-left font-bold disabled:opacity-60">
        <Smartphone size={20} className="text-brand" /> รับ Push บนเครื่องนี้
        <span className={`ml-auto w-10 rounded-full p-1 ${enabled ? 'bg-[#d45b00]' : 'bg-neutral-500'}`}>
          <span className={`block size-4 rounded-full bg-white motion-safe:transition-transform ${enabled ? 'translate-x-4' : ''}`} />
        </span>
      </button>
      <p className="my-3 text-xs leading-5 text-[#666] dark:text-[#bbb]">แจ้งเตือนแม้ปิดหน้าเว็บ โดยซ่อนชื่อคลิปบนหน้าจอล็อก การตั้งค่านี้ไม่มีผลต่อรายการในกระดิ่ง</p>
      {problem && <p role="alert" className="py-2 text-xs text-red-700 dark:text-red-400">{problem}</p>}
      {enabled && <>
        <h3 className="flex items-center gap-2 py-2 font-bold"><BellRing size={16} className="text-brand" /> ประเภทการแจ้งเตือน</h3>
        {pushGroups.map(([label, kinds]) => {
          const checked = kinds.some(kind => device.kinds.includes(kind));
          return (
            <label key={label} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-t border-black/5 dark:border-white/10">
              {label}
              <input type="checkbox" disabled={busy} checked={checked} className="size-4 accent-[#ff7a00]"
                onChange={() => save(checked ? device.kinds.filter(kind => !kinds.includes(kind)) : [...device.kinds, ...kinds])} />
            </label>
          );
        })}
      </>}
    </div>
  );
}
