import Hls from 'hls.js';
import { resolveClientPlaybackSource } from '@/lib/playbackResolver';

export const stages = ['ข้อมูลวิดีโอ', 'ข้อมูลสตรีม', 'เตรียมเพลย์ลิสต์', 'เริ่มโหลดจนได้ข้อมูลภาพ', 'รอเฟรมแรก'];

export async function readVideo(id, suffix, signal) {
  const response = await fetch(`/api/videos/${id}${suffix}`, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status} · ${suffix || 'metadata'}`);
  return response.json();
}

export async function measureViewer(video, id, signal, progress, onFrame) {
  const started = performance.now();
  let last = started;
  const times = [];
  function mark() {
    const now = performance.now();
    times.push(Math.round(now - last));
    last = now;
    progress([...times]);
  }
  await readVideo(id, '', signal);
  mark();
  const data = await readVideo(id, '/source', signal);
  mark();
  const source = await resolveClientPlaybackSource(data, signal);
  let hls, frame, timer;
  const events = new AbortController();
  const listen = (event, handler) => video.addEventListener(event, handler, { signal: events.signal });
  try {
    signal.throwIfAborted();
    if (!source?.url) throw new Error('ไม่มี URL สำหรับเล่นวิดีโอ');
    mark();
    const mse = source.type === 'hls' && Hls.isSupported();
    const engine = mse ? 'HLS.js' : source.type.toUpperCase() + ' native';
    let initial;
    return await new Promise((resolve, reject) => {
      let first, waitingAt, stalls = 0, stallMs = 0;
      const resume = () => {
        if (waitingAt) stallMs += performance.now() - waitingAt;
        waitingAt = null;
      };
      const done = () => {
        if (!first) return reject(new Error('จบก่อนแสดงเฟรมแรก'));
        resume();
        const quality = video.getVideoPlaybackQuality?.();
        resolve({ ...first, sampleMs: Math.round(performance.now() - last), stalls, stallMs: Math.round(stallMs),
          dropped: quality && initial ? quality.droppedVideoFrames - initial.droppedVideoFrames : null });
      };
      const ready = () => {
        if (first || !video.videoWidth) return;
        if (times.length === 3) mark();
        mark();
        initial = video.getVideoPlaybackQuality?.();
        first = { videoId: id, engine, stagesMs: times, totalMs: Math.round(last - started),
          height: video.videoHeight, method: video.requestVideoFrameCallback ? 'frame' : 'playing',
          timestamp: new Date().toISOString() };
        onFrame(first);
        timer = setTimeout(done, 10000);
      };
      signal.addEventListener('abort', () => reject(signal.reason), { once: true, signal: events.signal });
      listen('error', () => reject(new Error('เล่นวิดีโอไม่ได้ · MediaError ' + video.error?.code)));
      listen('ended', done);
      listen('waiting', () => {
        if (first && !waitingAt) { stalls++; waitingAt = performance.now(); }
      });
      listen('playing', resume);
      if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(ready);
      else listen('playing', ready);
      const play = () => video.play().catch(reject);
      if (mse) {
        hls = new Hls({ autoStartLoad: false, testBandwidth: false, maxBufferLength: 12 });
        hls.on(Hls.Events.ERROR, (_, e) => {
          if (e.fatal) reject(new Error('HLS · ' + e.details));
        });
        hls.on(Hls.Events.FRAG_LOADED, (_, { frag }) => {
          if (times.length === 3 && frag.type === 'main' && frag.sn !== 'initSegment') mark();
        });
        hls.on(Hls.Events.MANIFEST_PARSED, (_, { levels }) => {
          const index = levels.findIndex(l => l.height >= 360 && l.height <= 480);
          hls.startLevel = index < 0 ? 0 : index;
          hls.startLoad(0);
          play();
        });
        hls.attachMedia(video);
        hls.loadSource(source.url);
      } else {
        listen('loadeddata', () => { if (times.length === 3) mark(); });
        video.src = source.url;
        play();
      }
    });
  } finally {
    events.abort();
    clearTimeout(timer);
    if (frame != null) video.cancelVideoFrameCallback(frame);
    hls?.destroy();
    video.pause();
    video.removeAttribute('src');
    video.load();
    source?.blobUrls?.forEach(url => URL.revokeObjectURL(url));
  }
}
