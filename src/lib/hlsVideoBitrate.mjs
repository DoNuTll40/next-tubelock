const VIDEO_BUFFER_TYPES = new Set(['video', 'audiovideo']);

function* boxes(view, matchingType) {
  for (let offset = 0; offset < view.byteLength;) {
    const type = String.fromCharCode(
      view.getUint8(offset + 4), view.getUint8(offset + 5),
      view.getUint8(offset + 6), view.getUint8(offset + 7),
    );
    let size = view.getUint32(offset);
    const header = size === 1 ? 16 : 8;
    if (size === 1) size = Number(view.getBigUint64(offset + 8));
    if (size === 0) size = view.byteLength - offset;
    if (size < header || offset + size > view.byteLength) throw new RangeError('Invalid MP4 box size');
    if (!matchingType || type === matchingType) {
      yield { type, data: new DataView(view.buffer, view.byteOffset + offset + header, size - header) };
    }
    offset += size;
  }
}

function firstBox(view, type) {
  return view && boxes(view, type).next().value?.data;
}

function readVideoTrack(movie) {
  for (const { data: track } of boxes(movie, 'trak')) {
    const media = firstBox(track, 'mdia');
    const handler = firstBox(media, 'hdlr');
    if (handler?.getUint32(8) !== 0x76696465) continue; // vide

    const trackHeader = firstBox(track, 'tkhd');
    const mediaHeader = firstBox(media, 'mdhd');
    const id = trackHeader?.getUint32(trackHeader.getUint8(0) === 1 ? 20 : 12);
    const timescale = mediaHeader?.getUint32(mediaHeader.getUint8(0) === 1 ? 20 : 12);
    if (!id || !timescale) return null;

    const defaults = firstBox(movie, 'mvex');
    if (defaults) {
      for (const { data: trex } of boxes(defaults, 'trex')) {
        if (trex.getUint32(4) === id) {
          return { id, timescale, duration: trex.getUint32(12), size: trex.getUint32(16) };
        }
      }
    }
    return { id, timescale, duration: 0, size: 0 };
  }
  return null;
}

function readRun(run, defaultDuration, defaultSize) {
  const flags = run.getUint32(0);
  const count = run.getUint32(4);
  const hasDuration = Boolean(flags & 0x100);
  const hasSize = Boolean(flags & 0x200);
  const start = 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
  const stride = 4 * (Number(hasDuration) + Number(hasSize) + Number(Boolean(flags & 0x400)) + Number(Boolean(flags & 0x800)));
  if (start + count * stride > run.byteLength) throw new RangeError('Truncated MP4 sample table');

  let ticks = hasDuration ? 0 : count * defaultDuration;
  let bytes = hasSize ? 0 : count * defaultSize;
  if (hasDuration || hasSize) {
    for (let offset = start; offset < start + count * stride; offset += stride) {
      if (hasDuration) ticks += run.getUint32(offset);
      if (hasSize) bytes += run.getUint32(offset + (hasDuration ? 4 : 0));
    }
  }
  return { bytes, ticks };
}

// Read only MP4 headers. Video sample sizes exclude audio, container and initialization bytes.
function readVideoAppend(data, track) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let bytes = 0;
  let duration = 0;
  let mediaBytes = 0;
  for (const box of boxes(view)) {
    if (box.type === 'moov') track = readVideoTrack(box.data);
    if (box.type === 'mdat') mediaBytes += box.data.byteLength;
    if (box.type !== 'moof' || !track) continue;

    for (const { data: trackFragment } of boxes(box.data, 'traf')) {
      const header = firstBox(trackFragment, 'tfhd');
      if (header?.getUint32(4) !== track.id) continue;
      const flags = header.getUint32(0);
      const defaultsOffset = 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
      const defaultDuration = flags & 8 ? header.getUint32(defaultsOffset) : track.duration;
      const sizeOffset = defaultsOffset + (flags & 8 ? 4 : 0);
      const defaultSize = flags & 16 ? header.getUint32(sizeOffset) : track.size;
      for (const { data: run } of boxes(trackFragment, 'trun')) {
        const samples = readRun(run, defaultDuration, defaultSize);
        bytes += samples.bytes;
        duration += samples.ticks / track.timescale;
      }
    }
  }
  return { track, sample: bytes > 0 && bytes <= mediaBytes && duration > 0 ? { bytes, duration } : null };
}

export function registerHlsVideoBitrate(hls, events) {
  const tracks = new Map();
  let pending = new WeakMap();
  let buffered = new WeakMap();
  let playing = null;

  hls.on(events.BUFFER_RESET, () => {
    tracks.clear();
    pending = new WeakMap();
    buffered = new WeakMap();
  });
  hls.on(events.FRAG_LOADING, (_event, { frag, part }) => pending.delete(part ?? frag));
  hls.on(events.BUFFER_APPENDING, (_event, { type, frag, part, data }) => {
    if (!VIDEO_BUFFER_TYPES.has(type) || frag.type !== 'main') return;
    try {
      const { track, sample } = readVideoAppend(data, tracks.get(type));
      tracks.set(type, track);
      if (!sample) return;
      const key = part ?? frag;
      const previous = pending.get(key);
      pending.set(key, previous ? {
        bytes: previous.bytes + sample.bytes,
        duration: previous.duration + sample.duration,
      } : sample);
    } catch (error) {
      // A malformed append must not interfere with playback or publish a partial measurement.
      if (!(error instanceof RangeError)) throw error;
      pending.delete(part ?? frag);
    }
  });
  hls.on(events.FRAG_BUFFERED, (_event, { frag, part }) => {
    const key = part ?? frag;
    const sample = pending.get(key);
    if (!sample) return;
    pending.delete(key);
    const kbps = Math.round(sample.bytes * 8 / (sample.duration * 1000));
    if (!part) {
      buffered.set(frag, { kbps });
    } else {
      const parts = buffered.get(frag)?.parts ?? new Map();
      parts.set(part.index, { part, kbps });
      buffered.set(frag, { parts });
    }
  });
  hls.on(events.FRAG_CHANGED, (_event, { frag }) => { playing = frag; });

  return (time) => {
    if (!playing || !Number.isFinite(time) || time < playing.start || time >= playing.end) return null;
    const sample = buffered.get(playing);
    if (sample?.parts) {
      for (const { part, kbps } of sample.parts.values()) {
        if (time >= part.start && time < part.end) return kbps;
      }
    }
    return sample?.kbps ?? null;
  };
}
