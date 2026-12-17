import { after } from 'next/server';
import { dispatchPush } from './webPush.js';

export function pushAfter(sql) {
  if (!process.env.VAPID_PRIVATE_KEY) return;
  after(async () => {
    try { await dispatchPush(sql); }
    catch { console.warn('[Web Push] delivery deferred'); }
  });
}
