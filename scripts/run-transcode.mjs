import { fork } from 'node:child_process';
import { runWithRetry } from './transcode-retry.mjs';

// Keep retry deadlines out of worker stdout and GitHub output variables.
process.exitCode = await runWithRetry(() => new Promise((resolve, reject) => {
  const worker = fork(new URL('./transcode-worker.js', import.meta.url));
  let retryAt = 0;
  worker.on('message', message => {
    if (Number.isFinite(message?.retryAt)) retryAt = Math.max(retryAt, message.retryAt);
  });
  worker.once('error', reject);
  worker.once('close', (code, signal) => {
    if (signal === 'SIGTERM' || signal === 'SIGINT') reject(Error('Encode cancelled'));
    else resolve({ code: code ?? 1, retryAt });
  });
}));
