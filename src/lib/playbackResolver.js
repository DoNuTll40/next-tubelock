/**
 * Playback Resolver for OneDrive Streams (MP4 and HLS with nested ABR Blob URLs)
 */

import { parseMasterStreamCapabilities } from './mediaBadges.mjs';

function resolveSegmentUrl(rawUri, segmentUrlMap, fallbackBaseUrl = '') {
  const trimmed = String(rawUri || '').trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('blob:')) return trimmed;

  const cleanRel = trimmed.replace(/^\.?\//, '');
  const baseName = cleanRel.includes('/') ? cleanRel.slice(cleanRel.lastIndexOf('/') + 1) : cleanRel;
  const cleanBase = cleanRel.replace(/\.(ts|m4s)$/i, '');
  const realSegmentUrl =
    segmentUrlMap[trimmed] ||
    segmentUrlMap[cleanRel] ||
    segmentUrlMap[baseName] ||
    segmentUrlMap[cleanRel.toLowerCase()] ||
    segmentUrlMap[baseName.toLowerCase()] ||
    segmentUrlMap[`${cleanBase}.ts`] ||
    segmentUrlMap[`${cleanBase}.m4s`] ||
    segmentUrlMap[cleanBase];
  if (realSegmentUrl) return realSegmentUrl;
  if (fallbackBaseUrl) {
    const encodedRel = cleanRel.split('/').map(encodeURIComponent).join('/');
    return `${fallbackBaseUrl}/${encodedRel}`;
  }
  return null;
}

async function rewriteSubPlaylistToBlobUrl(
  subPlaylistUrl,
  segmentUrlMap,
  preloadedText = null,
  fallbackBaseUrl = '',
  signal
) {
  let text = preloadedText;
  if (!text) {
    const res = await fetch(subPlaylistUrl, { signal });
    if (!res.ok) throw new Error(`ไม่สามารถโหลด Sub-Playlist จาก URL: ${subPlaylistUrl}`);
    text = await res.text();
  }

  const rewritten = text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#EXT-X-MAP:')) {
        return line.replace(/URI="([^"]+)"/i, (full, uriVal) => {
          const mapped = resolveSegmentUrl(uriVal, segmentUrlMap, fallbackBaseUrl);
          return mapped ? `URI="${mapped}"` : full;
        });
      }
      if (trimmed.startsWith('#')) return line;

      return resolveSegmentUrl(trimmed, segmentUrlMap, fallbackBaseUrl) || line;
    })
    .join('\n');

  const blob = new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' });
  return URL.createObjectURL(blob);
}

function parseVttTimeToSeconds(timeStr) {
  if (!timeStr) return 0;
  const parts = timeStr.split(':');
  if (parts.length === 3) {
    const [h, m, rest] = parts;
    const [s, ms] = (rest || '').split('.');
    return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms || 0) / 1000;
  }
  if (parts.length === 2) {
    const [m, rest] = parts;
    const [s, ms] = (rest || '').split('.');
    return Number(m) * 60 + Number(s) + Number(ms || 0) / 1000;
  }
  return Number(timeStr) || 0;
}

function resolveSpriteUrl(spriteMap, fileName) {
  if (!spriteMap || !fileName) return fileName;
  const clean = fileName.replace(/^\.?\//, '').trim();
  if (spriteMap[clean]) return spriteMap[clean];
  const lower = clean.toLowerCase();
  if (spriteMap[lower]) return spriteMap[lower];
  if (lower.includes('_sd_') && spriteMap[lower.replace('_sd_', '_')]) {
    return spriteMap[lower.replace('_sd_', '_')];
  }
  if (!lower.includes('_sd_') && spriteMap[lower.replace('sprite_', 'sprite_sd_')]) {
    return spriteMap[lower.replace('sprite_', 'sprite_sd_')];
  }
  const match = lower.match(/(\d+)\./);
  if (match && !lower.includes('_hd_') && spriteMap[match[1]]) {
    return spriteMap[match[1]];
  }
  return fileName;
}

async function parseSingleVtt(vttUrl, spriteMap, defaultW, defaultH, colsCount) {
  try {
    const res = await fetch(vttUrl);
    if (!res.ok) return null;
    const text = await res.text();

    const cues = [];
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.includes('-->')) {
        const [startStr, endStr] = line.split('-->').map((s) => s.trim());
        const cueMediaLine = lines[i + 1];
        if (!cueMediaLine) continue;

        const [fileName, frag] = cueMediaLine.split('#xywh=');
        if (!frag) continue;
        const [x, y, w, h] = frag.split(',').map(Number);
        const resolvedSpriteUrl = resolveSpriteUrl(spriteMap, fileName);

        cues.push({
          start: parseVttTimeToSeconds(startStr),
          end: parseVttTimeToSeconds(endStr),
          url: resolvedSpriteUrl,
          x,
          y,
          w: w || defaultW,
          h: h || defaultH,
          col: Math.round(x / (w || defaultW)),
          row: Math.round(y / (h || defaultH)),
          cols: colsCount,
        });
      }
    }
    return cues;
  } catch (_) {
    return null;
  }
}

export function isFetchableStoryboardUrl(url) {
  return typeof url === 'string' && /^(?:https?:\/\/|\/)/i.test(url.trim());
}

/**
 * Collect deduplicated fetchable Tier-1 SD sprite sheet URLs for background preloading.
 * Supports both direct OneDrive/CDN URLs (https://...) and restricted proxy URLs (/api/...).
 */
export function getStoryboardSdPreloadUrls(storyboard, maxSheets = 8) {
  if (!storyboard) return [];
  const sdCues = storyboard.cuesSD || storyboard.cues || [];
  const rawUrls = sdCues.length > 0
    ? sdCues.map((cue) => cue?.url)
    : Object.entries(storyboard.spriteMap || {})
      .filter(([name]) => /^sprite_(?:sd_)?\d+\./i.test(name))
      .map(([, url]) => url);

  return [...new Set(rawUrls.filter(isFetchableStoryboardUrl))].slice(0, maxSheets);
}

/**
 * Resolve Tier-1 (SD) and Tier-2 (HD) sprite sheet frame descriptors for a given second.
 * Never invents unverified /streams/.../thumbnails/ 404 fallback paths.
 */
export function resolveStoryboardFrame(storyboard, targetSec) {
  if (!storyboard) return { sd: null, hd: null };

  const safeSec = Math.max(0, Number(targetSec) || 0);
  const cuesSD = storyboard.cuesSD || storyboard.cues || [];
  const spriteMap = storyboard.spriteMap || {};
  const interval = storyboard.interval || 5;

  let resolvedUrl = null;
  let col = 0;
  let row = 0;
  let cols = 10;
  let rows = 10;

  if (cuesSD.length > 0) {
    let cue = cuesSD.find((c) => safeSec >= c.start && safeSec < c.end);
    if (!cue) {
      const estIdx = Math.min(cuesSD.length - 1, Math.max(0, Math.floor(safeSec / interval)));
      cue = cuesSD[estIdx] || cuesSD[0];
    }
    if (cue && isFetchableStoryboardUrl(cue.url)) {
      resolvedUrl = cue.url;
      col = cue.col ?? 0;
      row = cue.row ?? 0;
      cols = cue.cols || 10;
      rows = cols;
    }
  }

  if (!isFetchableStoryboardUrl(resolvedUrl)) {
    const frameIndex = Math.floor(safeSec / interval);
    const sheetIndex = Math.floor(frameIndex / 100) + 1;
    const indexInSheet = frameIndex % 100;
    col = indexInSheet % 10;
    row = Math.floor(indexInSheet / 10);
    cols = 10;

    const sheetPadded = String(sheetIndex).padStart(3, '0');
    const candidate =
      spriteMap[`sprite_sd_${sheetPadded}.jpg`] ||
      spriteMap[`sprite_${sheetPadded}.jpg`] ||
      spriteMap[sheetPadded] ||
      spriteMap[String(sheetIndex)] ||
      null;
    resolvedUrl = isFetchableStoryboardUrl(candidate) ? candidate : null;
    if (!resolvedUrl) {
      const hdSheet = String(Math.floor(frameIndex / 25) + 1).padStart(3, '0');
      const hdUrl = spriteMap['sprite_hd_' + hdSheet + '.jpg'];
      if (isFetchableStoryboardUrl(hdUrl)) {
        resolvedUrl = hdUrl;
        cols = rows = 5;
        col = frameIndex % 5;
        row = Math.floor((frameIndex % 25) / 5);
      }
    }
  }

  let sd = null;
  if (resolvedUrl) {
    const posX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
    const posY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
    sd = {
      url: resolvedUrl,
      style: {
        backgroundImage: `url("${resolvedUrl}")`,
        backgroundPosition: `${posX}% ${posY}%`,
        backgroundSize: `${cols * 100}% ${rows * 100}%`,
        opacity: '1',
      },
    };
  }

  let hd = null;
  const cuesHD = storyboard.cuesHD || [];
  if (cuesHD.length > 0) {
    let hdCue = cuesHD.find((c) => safeSec >= c.start && safeSec < c.end);
    if (!hdCue) {
      const estIdx = Math.min(cuesHD.length - 1, Math.max(0, Math.floor(safeSec / interval)));
      hdCue = cuesHD[estIdx];
    }
    if (hdCue && isFetchableStoryboardUrl(hdCue.url)) {
      const hdCol = hdCue.col ?? 0;
      const hdRow = hdCue.row ?? 0;
      const hdCols = hdCue.cols || 5;
      const posX = hdCols > 1 ? (hdCol / (hdCols - 1)) * 100 : 0;
      const posY = hdCols > 1 ? (hdRow / (hdCols - 1)) * 100 : 0;
      hd = {
        url: hdCue.url,
        style: {
          backgroundImage: `url("${hdCue.url}")`,
          backgroundPosition: `${posX}% ${posY}%`,
          backgroundSize: `${hdCols * 100}% ${hdCols * 100}%`,
          opacity: '1',
        },
      };
    }
  }

  return { sd, hd };
}

export async function loadWatchStoryboard(url, signal) {
  for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
    try {
      const response = await fetch(url, { method: 'POST', signal, cache: 'no-store' });
      if (response.ok) {
        const { items } = await response.json();
        if (signal.aborted) return null;
        const preview = await resolveStoryboard(items);
        if (preview && !signal.aborted &&
            (preview.cues?.some(cue => isFetchableStoryboardUrl(cue.url)) || Object.keys(preview.spriteMap).length)) {
          return preview;
        }
      } else if (response.status < 500) return null;
    } catch (error) {
      if (signal.aborted || attempt) throw error;
    }
    if (!attempt && !signal.aborted) await new Promise(resolve => setTimeout(resolve, 1200));
  }
  return null;
}

export async function resolveStoryboard(items) {
  if (!Array.isArray(items)) return null;

  let vttDefault = null;
  let vttSD = null;
  let vttHD = null;
  const spriteMap = {};

  for (const item of items) {
    if (!item.downloadUrl) continue;
    const lower = item.name.toLowerCase();
    if (lower === 'thumbnails_hd.vtt') {
      vttHD = item;
    } else if (lower === 'thumbnails_sd.vtt') {
      vttSD = item;
    } else if (/^thumbnails.*\.vtt$/i.test(lower)) {
      vttDefault = item;
    } else if (lower.startsWith('sprite_') && (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp') || lower.endsWith('.png'))) {
      spriteMap[item.name] = item.downloadUrl;
      spriteMap[lower] = item.downloadUrl;
      if (lower.includes('_sd_')) {
        spriteMap[lower.replace('_sd_', '_')] = item.downloadUrl;
      } else if (!lower.includes('_hd_')) {
        spriteMap[lower.replace('sprite_', 'sprite_sd_')] = item.downloadUrl;
      }
      const match = lower.match(/(\d+)\./);
      if (match && !lower.includes('_hd_')) {
        spriteMap[match[1]] = item.downloadUrl;
        spriteMap[String(parseInt(match[1], 10))] = item.downloadUrl;
      }
    }
  }

  const primarySD = vttSD || vttDefault;
  if (!primarySD && !vttHD) {
    // Fallback: If sprite sheets exist in spriteMap, enable math-based scrubbing
    if (Object.keys(spriteMap).length > 0) {
      return {
        cues: [],
        cuesSD: [],
        cuesHD: null,
        spriteMap,
        interval: 5,
      };
    }
    return null;
  }

  try {
    const [cuesSD, cuesHD] = await Promise.all([
      primarySD ? parseSingleVtt(primarySD.downloadUrl, spriteMap, 160, 90, 10) : null,
      vttHD ? parseSingleVtt(vttHD.downloadUrl, spriteMap, 320, 180, 5) : null,
    ]);

    const activeCues = cuesSD?.length ? cuesSD : cuesHD || [];
    return {
      cues: activeCues, // Default SD
      cuesSD: activeCues,
      cuesHD: cuesHD || null,
      spriteMap,
      interval: activeCues.length > 1 ? Math.max(1, activeCues[1].start - activeCues[0].start) : 5,
    };
  } catch (err) {
    console.warn('[Storyboard Resolver Warning]:', err.message);
    if (Object.keys(spriteMap).length > 0) {
      return { cues: [], cuesSD: [], cuesHD: null, spriteMap, interval: 5 };
    }
    return null;
  }
}

export async function resolveClientPlaybackSource(sourceData, signal) {
  if (!sourceData) throw new Error('ไม่พบข้อมูล Source');

  // Case 1: Standalone MP4 / Direct stream
  if (sourceData.type === 'mp4' || sourceData.url) {
    return {
      type: 'mp4',
      url: sourceData.url,
      blobUrls: [],
      storyboard: null,
    };
  }

  // Case 2: HLS Stream from OneDrive items
  if (sourceData.type === 'hls' && Array.isArray(sourceData.items)) {
    const items = sourceData.items;
    const isPartial = Boolean(sourceData.partial);
    const streamFolder = sourceData.streamFolder || '';
    const fallbackBaseUrl =
      isPartial && streamFolder && typeof window !== 'undefined'
        ? `${window.location.origin}/streams/${encodeURIComponent(streamFolder)}`
        : '';

    // ⚡ Non-blocking Storyboard: Download & parse VTT thumbnails in the background so video begins buffering immediately
    const storyboardPromise = resolveStoryboard(items);
    const segmentUrlMap = {};
    const hiResFileUrlMap = {};
    const subPlaylistItems = {};
    let masterPlaylistItem = null;
    const createdBlobUrls = [];

    for (const item of items) {
      if (!item?.name) continue;
      const downloadUrl = item.downloadUrl;
      const lowerName = item.name.toLowerCase();

      if (lowerName === 'master.m3u8') {
        if (item.content || downloadUrl) masterPlaylistItem = item;
      } else if (lowerName.endsWith('.m3u8')) {
        if (item.content || downloadUrl) subPlaylistItems[item.name] = item;
      } else if (
        (lowerName.endsWith('.wav') || lowerName.endsWith('.flac')) &&
        downloadUrl
      ) {
        const cleanName = item.name.replace(/^\.?\//, '');
        hiResFileUrlMap[item.name] = downloadUrl;
        hiResFileUrlMap[cleanName] = downloadUrl;
        hiResFileUrlMap[cleanName.toLowerCase()] = downloadUrl;
      } else if (
        (lowerName.endsWith('.ts') || lowerName.endsWith('.m4s') || lowerName.endsWith('.mp4')) &&
        downloadUrl
      ) {
        const cleanName = item.name.replace(/^\.?\//, '');
        const cleanLower = cleanName.toLowerCase();
        segmentUrlMap[item.name] = downloadUrl;
        segmentUrlMap[cleanName] = downloadUrl;
        segmentUrlMap[cleanLower] = downloadUrl;
        if (lowerName.endsWith('.ts') || lowerName.endsWith('.m4s')) {
          const baseName = cleanName.replace(/\.(ts|m4s)$/i, '');
          const ext = lowerName.endsWith('.m4s') ? '.m4s' : '.ts';
          segmentUrlMap[`${baseName}${ext}`] = downloadUrl;
          segmentUrlMap[baseName] = downloadUrl;
        }
      }
    }

    // ABR Multi-Quality Mode with master.m3u8
    if (masterPlaylistItem && (masterPlaylistItem.content || masterPlaylistItem.downloadUrl)) {
      const subPlaylistBlobUrlMap = {};
      const subPlaylistEntries = Object.entries(subPlaylistItems);

      // ⚡ โหลด master.m3u8 ขนานกับ sub-playlist ทั้งหมด (ถ้ามี content แคชมาแล้วจาก server ใช้ทันที 0ms!)
      const masterTextPromise = masterPlaylistItem.content
        ? Promise.resolve(masterPlaylistItem.content)
        : fetch(masterPlaylistItem.downloadUrl, { signal }).then((res) => {
            if (!res.ok) throw new Error('ดาวน์โหลด master.m3u8 ไม่สำเร็จ');
            return res.text();
          });
      masterTextPromise.catch(() => {});

      await Promise.all(
        subPlaylistEntries.map(async ([fileName, item]) => {
          try {
            const blobUrl = await rewriteSubPlaylistToBlobUrl(
              item.downloadUrl,
              segmentUrlMap,
              item.content,
              fallbackBaseUrl,
              signal
            );
            createdBlobUrls.push(blobUrl);
            subPlaylistBlobUrlMap[fileName] = blobUrl;
            subPlaylistBlobUrlMap[fileName.toLowerCase()] = blobUrl;
            subPlaylistBlobUrlMap[fileName.replace(/^\.?\//, '')] = blobUrl;
          } catch (err) {
            console.warn(`[HLS Resolver] ข้าม playlist "${fileName}":`, err);
          }
        })
      );

      let masterText;
      try {
        masterText = await masterTextPromise;
        signal?.throwIfAborted();
      } catch (error) {
        createdBlobUrls.forEach(url => URL.revokeObjectURL(url));
        throw error;
      }

      const streamCapabilities = parseMasterStreamCapabilities(masterText);

      let detectedAspect = null;
      const resMatches = [...masterText.matchAll(/RESOLUTION=(\d+)x(\d+)/gi)];
      const bestResMatch = resMatches.length > 0 ? resMatches[resMatches.length - 1] : null;
      if (bestResMatch) {
        const mw = parseInt(bestResMatch[1], 10);
        const mh = parseInt(bestResMatch[2], 10);
        if (mw > 0 && mh > 0) {
          detectedAspect = mw / mh;
        }
      }

      let audioChannels = null;
      let audioLayout = null;
      const audioMetaMatch = masterText.match(
        /#EXT-X-TUBELOCK-AUDIO:CHANNELS=(\d+)(?:,LAYOUT=([^\s,]+))?/i
      );
      if (audioMetaMatch) {
        audioChannels = parseInt(audioMetaMatch[1], 10);
        if (!Number.isFinite(audioChannels)) audioChannels = null;
        audioLayout = audioMetaMatch[2] ? audioMetaMatch[2].trim().toLowerCase() : null;
      }

      let hiResAudio = null;
      const hiResLineMatch = masterText.match(/#EXT-X-TUBELOCK-HIRES:([^\r\n]+)/i);
      if (hiResLineMatch) {
        const attrs = {};
        for (const pair of hiResLineMatch[1].split(',')) {
          const eqIdx = pair.indexOf('=');
          if (eqIdx > 0) {
            attrs[pair.slice(0, eqIdx).trim().toUpperCase()] = pair.slice(eqIdx + 1).trim();
          }
        }
        const hrFile = (attrs.FILE || '').replace(/^\.?\//, '');
        const hrFormat = (attrs.FORMAT || (hrFile.toLowerCase().endsWith('.flac') ? 'flac' : 'wav')).toLowerCase();
        const hrUrl =
          (hrFile && (hiResFileUrlMap[hrFile] || hiResFileUrlMap[hrFile.toLowerCase()])) ||
          (hrFile && fallbackBaseUrl ? `${fallbackBaseUrl}/${encodeURIComponent(hrFile)}` : null);
        if (hrFile && hrUrl) {
          hiResAudio = {
            url: hrUrl,
            file: hrFile,
            format: hrFormat === 'flac' ? 'flac' : 'wav',
            bits: parseInt(attrs.BITS, 10) || 24,
            sampleRate: parseInt(attrs.RATE, 10) || 48000,
            channels: parseInt(attrs.CHANNELS, 10) || audioChannels || 2,
            layout: (attrs.LAYOUT || audioLayout || 'stereo').toLowerCase(),
            bytes: parseInt(attrs.BYTES, 10) || 0,
          };
        }
      } else {
        const fallbackFile = hiResFileUrlMap['audio_hires.wav']
          ? 'audio_hires.wav'
          : hiResFileUrlMap['audio_hires.flac']
            ? 'audio_hires.flac'
            : null;
        if (fallbackFile) {
          hiResAudio = {
            url: hiResFileUrlMap[fallbackFile],
            file: fallbackFile,
            format: fallbackFile.endsWith('.flac') ? 'flac' : 'wav',
            bits: 24,
            sampleRate: 48000,
            channels: audioChannels || 2,
            layout: audioLayout || 'stereo',
            bytes: 0,
          };
        }
      }

      const lines = masterText.split('\n');
      const rewrittenLines = [];
      let pendingStreamInf = null;

      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();

        if (!trimmed) continue;

        if (trimmed.startsWith('#EXT-X-STREAM-INF:')) {
          pendingStreamInf = rawLine;
          continue;
        }

        if (pendingStreamInf) {
          // This line is the URI for the pending resolution stream
          const cleanName = trimmed.replace(/^\.?\//, '');
          const mappedBlobUrl =
            subPlaylistBlobUrlMap[trimmed] ||
            subPlaylistBlobUrlMap[cleanName] ||
            subPlaylistBlobUrlMap[cleanName.toLowerCase()];

          if (mappedBlobUrl) {
            rewrittenLines.push(pendingStreamInf);
            rewrittenLines.push(mappedBlobUrl);
          } else {
            console.warn(`[HLS Resolver] ข้ามระดับความละเอียดที่ไม่มีไฟล์บน OneDrive: ${trimmed}`);
          }
          pendingStreamInf = null;
          continue;
        }

        rewrittenLines.push(rawLine);
      }

      // If all stream lines were filtered out, fallback to first available sub-playlist
      const validStreamsCount = rewrittenLines.filter((l) => l.startsWith('blob:')).length;
      if (validStreamsCount === 0 && createdBlobUrls.length > 0) {
        return {
          type: 'hls',
          url: createdBlobUrls[0],
          blobUrls: createdBlobUrls,
          storyboardPromise,
          aspectRatio: detectedAspect,
          audioChannels,
          audioLayout,
          hiResAudio,
          streamCapabilities,
          segmentUrlMap,
          partial: isPartial,
          streamFolder,
        };
      }

      const rewrittenMaster = rewrittenLines.join('\n');
      const masterBlob = new Blob([rewrittenMaster], { type: 'application/vnd.apple.mpegurl' });
      const masterBlobUrl = URL.createObjectURL(masterBlob);
      createdBlobUrls.push(masterBlobUrl);

      return {
        type: 'hls',
        url: masterBlobUrl,
        blobUrls: createdBlobUrls,
        storyboardPromise,
        aspectRatio: detectedAspect,
        audioChannels,
        audioLayout,
        hiResAudio,
        streamCapabilities,
        segmentUrlMap,
        partial: isPartial,
        streamFolder,
      };
    }

    // Fallback: Single playlist .m3u8
    const singlePlaylist = Object.values(subPlaylistItems)[0];
    if (!singlePlaylist || (!singlePlaylist.content && !singlePlaylist.downloadUrl)) {
      throw new Error('ไม่พบไฟล์ playlist (.m3u8) ในชุดสตรีม HLS');
    }

    const singleBlobUrl = await rewriteSubPlaylistToBlobUrl(
      singlePlaylist.downloadUrl,
      segmentUrlMap,
      singlePlaylist.content,
      fallbackBaseUrl,
      signal
    );
    createdBlobUrls.push(singleBlobUrl);

    return {
      type: 'hls',
      url: singleBlobUrl,
      blobUrls: createdBlobUrls,
      storyboardPromise,
      segmentUrlMap,
      partial: isPartial,
      streamFolder,
    };
  }

  throw new Error('รูปแบบของแหล่งวิดีโอไม่ถูกต้อง');
}


// ⚡ Preload & deduplicate dynamic import of hls.js across /watch & VideoPlayer
let hlsModulePromise = null;
export function preloadHlsModule() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!hlsModulePromise) {
    hlsModulePromise = import('hls.js')
      .then((mod) => mod.default || mod)
      .catch((err) => {
        hlsModulePromise = null;
        throw err;
      });
  }
  return hlsModulePromise;
}

// ⚡ Client-side In-Memory & In-Flight Source Cache
// แชร์ผลลัพธ์ระหว่างการ pre-warm บน VideoCard (hover / touch / mousedown) กับหน้า WatchClient
// ทำให้ไม่ต้องยิง fetch('/api/videos/[id]/source') ซ้ำเป็นรอบที่ 2 เมื่อกดเข้าหน้าดูวิดีโอ
const clientSourceCache = new Map();
const CLIENT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 นาที

export function fetchVideoSourceClient(
  videoId,
  { forceFresh = false, lowPriority = false, showAdultPreviews = false, version = null, preferFull = false } = {}
) {
  const verKey = version != null && String(version).trim() !== '' ? String(version).trim() : 'default';
  const key = `${videoId}:v:${verKey}${showAdultPreviews ? ':previews' : ''}`;
  const now = Date.now();

  if (forceFresh) {
    clientSourceCache.delete(key);
  } else {
    const existing = clientSourceCache.get(key);
    if (existing && existing.expiresAt > now && (!preferFull || !existing.isPartial)) {
      return existing.promise;
    }
  }

  const query = new URLSearchParams();
  if (forceFresh) query.set('fresh', '1');
  if (preferFull) query.set('full', '1');
  if (showAdultPreviews) query.set('previews', '1');
  if (verKey !== 'default') query.set('v', verKey);
  const url = `/api/videos/${videoId}/source${query.size ? `?${query}` : ''}`;
  const promise = fetch(url, {
    method: 'GET',
    cache: 'no-store',
    ...(lowPriority ? { priority: 'low' } : {}),
  }).then(async (res) => {
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `ไม่สามารถโหลดวิดีโอได้ (รหัส ${res.status})`);
    }
    return res.json();
  });

  const entry = {
    promise,
    expiresAt: now + CLIENT_CACHE_TTL_MS,
    isPartial: !preferFull,
  };

  promise
    .then((data) => {
      const cur = clientSourceCache.get(key);
      if (cur !== entry) return;
      if (data?.partial) {
        entry.isPartial = true;
        entry.expiresAt = Date.now() + 2500;
      } else {
        entry.isPartial = false;
        entry.expiresAt = Date.now() + CLIENT_CACHE_TTL_MS;
      }
    })
    .catch(() => {
      const cur = clientSourceCache.get(key);
      if (cur && cur.promise === promise) {
        clientSourceCache.delete(key);
      }
    });

  clientSourceCache.set(key, entry);

  return promise;
}

export function invalidateClientVideoCache(videoId) {
  if (!videoId) return;
  const idStr = String(videoId);
  clientSourceCache.delete(idStr);
  clientSourceCache.delete(`${idStr}:previews`);
  for (const key of clientSourceCache.keys()) {
    if (key.startsWith(`${idStr}:`)) {
      clientSourceCache.delete(key);
    }
  }
}

export function prewarmVideoSourceClient(videoId, { immediate = false, version = null } = {}) {
  if (!videoId) return;
  fetchVideoSourceClient(videoId, { lowPriority: !immediate, version }).catch(() => {});
}
