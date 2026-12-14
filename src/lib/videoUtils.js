/**
 * Video Utilities: Resolution classification, frame rate, aspect ratio, and codec formatting
 */

import { getSourceResolutionLabel } from './transcodeResolution.mjs';

const SOURCE_RESOLUTION_LABELS = {
  '4K': '4K (2160p)',
  '2K': '2K (1440p)',
  '1080p': '1080p (Full HD)',
  '720p': '720p (HD)',
  '480p': '480p (SD)',
  '360p': '360p',
  '240p': '240p',
  '144p': '144p',
};

/**
 * Format Aspect Ratio according to YouTube & Engineering Spec:
 * Handles standard aspect ratios (16:9, 4:3, 9:16, 1:1, 21:9)
 * and custom pixel aspect ratios without ugly joined strings like '1920:1013'.
 */
export function formatAspectRatio(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return 'Auto';

  const ratio = Number((w / h).toFixed(2));

  if (ratio >= 1.70 && ratio <= 1.85) return '16:9 (Widescreen)';
  if (ratio >= 1.30 && ratio <= 1.37) return '4:3 (Standard)';
  if (ratio >= 0.54 && ratio <= 0.58) return '9:16 (Vertical / Shorts)';
  if (ratio >= 0.95 && ratio <= 1.05) return '1:1 (Square)';
  if (ratio >= 2.30 && ratio <= 2.45) return '21:9 (Cinematic Scope)';

  // Custom aspect ratio: show exact dimensions with computed ratio
  return `${w} x ${h} (${ratio.toFixed(2)}:1)`;
}

/**
 * Detect Resolution Label according to Engineering Spec:
 * Accounts for orientation and handles client-side hardware decode downscale limits
 * (e.g. 4K AV1/HEVC downscaled to 1920 by HTML5 Video Element).
 */
export function detectResolutionLabel(width = 0, height = 0, options = {}) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const { fileSize = 0, codec = '' } = options;

  const isLargeFile = fileSize >= 50 * 1024 * 1024;
  const codecLower = String(codec).toLowerCase();
  const isModernCodec = ['av1', 'av01', 'hevc', 'hvc1', 'hev1', 'h.265'].some((c) =>
    codecLower.includes(c)
  );

  if (w > 0 || h > 0) {
    // Client-side decode limit fallback: file is large, modern codec, but browser reported 1920 or lower
    if (isLargeFile && isModernCodec && w <= 1920 && h <= 1080) {
      return '4K (Source ตรวจพบ)';
    }

    return SOURCE_RESOLUTION_LABELS[getSourceResolutionLabel(w, h)];
  }

  if (isLargeFile && isModernCodec) {
    return '4K (Source ตรวจพบ)';
  }

  return 'รอผลวิเคราะห์จาก Server';
}

/**
 * Fast inspection of file header (first 128KB) to detect true video codec
 * without needing browser HTML5 video decoder.
 */
export async function detectCodecFromHeader(file) {
  if (!file || typeof file.slice !== 'function') return '';
  try {
    const slice = file.slice(0, 131072);
    const buffer = await slice.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let str = '';
    for (let i = 0; i < bytes.length; i++) {
      const code = bytes[i];
      if (code >= 32 && code <= 126) {
        str += String.fromCharCode(code);
      } else {
        str += ' ';
      }
    }
    const lower = str.toLowerCase();
    if (lower.includes('av01') || lower.includes('av1')) return 'av1';
    if (lower.includes('hvc1') || lower.includes('hev1') || lower.includes('hevc')) return 'hevc';
    if (lower.includes('vp09') || lower.includes('vp9')) return 'vp9';
    if (lower.includes('avc1') || lower.includes('h264')) return 'h264';
    return '';
  } catch {
    return '';
  }
}

/**
 * Classify video resolution into standard brackets:
 * 4K, 2K, 1080p, 720p, 480p, 360p, 240p, 144p
 *
 * Accounts for widescreen / cinematic crop (e.g. 3840x2026 or 3840x1600 is 4K!)
 * as well as vertical formats (e.g. 2160x3840 is 4K!)
 */
export function classifyResolution(width = 0, height = 0, fallbackStr = '') {
  const w = Number(width) || 0;
  const h = Number(height) || 0;

  if (w > 0 || h > 0) {
    const maxDim = Math.max(w, h);
    const minDim = Math.min(w, h) || maxDim;

    // 4K Ultra HD (Standard 3840x2160, Cinema 4096x2160, Widescreen 3840x2026/1600)
    if (maxDim >= 3600 || minDim >= 2000) {
      return '4K';
    }

    // 2K / 1440p Quad HD (Standard 2560x1440, Ultrawide 2560x1080)
    if (maxDim >= 2300 || minDim >= 1350) {
      return '2K';
    }

    // 1080p Full HD (Standard 1920x1080, Cinematic 1920x800)
    if (maxDim >= 1700 || minDim >= 950) {
      return '1080p';
    }

    // 720p HD (Standard 1280x720, Cinematic 1280x536)
    if (maxDim >= 1100 || minDim >= 650) {
      return '720p';
    }

    // 480p SD (Standard 854x480, 720x480, 640x480)
    if (maxDim >= 750 || minDim >= 440) {
      return '480p';
    }

    // 360p (Standard 640x360)
    if (maxDim >= 540 || minDim >= 320) {
      return '360p';
    }

    // 240p (Standard 426x240)
    if (maxDim >= 380 || minDim >= 200) {
      return '240p';
    }

    // 144p
    return '144p';
  }

  // Fallback parsing from existing text like '2026p', '2160p', '1080p', '2K'
  return formatResolutionBadge(fallbackStr);
}

/**
 * Format any stored resolution string into clean display badge
 * e.g. '2026p' -> '4K', '2160p' -> '4K', '1440p' -> '2K'
 */
export function formatResolutionBadge(resStr = '') {
  if (!resStr) return 'HD';
  const str = String(resStr).trim().toUpperCase();

  if (str === '4K' || str === 'UHD' || str.includes('2160')) return '4K';
  if (str === '2K' || str === 'QHD' || str.includes('1440')) return '2K';
  if (str.includes('1080') || str === 'FHD') return '1080p';
  if (str.includes('720') || str === 'HD') return '720p';
  if (str.includes('480')) return '480p';
  if (str.includes('360')) return '360p';
  if (str.includes('240')) return '240p';
  if (str.includes('144')) return '144p';

  // Check numeric value if like '2026p' or '2026'
  const match = str.match(/(\d+)/);
  if (match) {
    const val = parseInt(match[1], 10);
    if (val >= 2000) return '4K';
    if (val >= 1350) return '2K';
    if (val >= 950) return '1080p';
    if (val >= 650) return '720p';
    if (val >= 440) return '480p';
    if (val >= 320) return '360p';
    if (val >= 200) return '240p';
    return '144p';
  }

  return resStr;
}

/**
 * Format HLS quality level with resolution and optional FPS suffix (YouTube style)
 * e.g. (2160, 60) -> { label: '2160p60', badge: '4K', height: 2160 }
 *      (1440, 60) -> { label: '1440p60', badge: 'HD', height: 1440 }
 *      (1080, 60) -> { label: '1080p60', badge: 'HD', height: 1080 }
 *      (720, 60)  -> { label: '720p60', badge: null, height: 720 }
 *      (480, 60)  -> { label: '480p', badge: null, height: 480 }
 *      (360, 30)  -> { label: '360p', badge: null, height: 360 }
 *      (240, 30)  -> { label: '240p', badge: null, height: 240 }
 *      (144, 30)  -> { label: '144p', badge: null, height: 144 }
 */
export function formatQualityLevel(height, fps = null, isHdr = false) {
  const h = parseInt(height, 10) || 0;
  const numFps = parseFloat(fps) || 0;
  // YouTube standard: High frame rate (50 or 60) applies to 720p and above
  const isHighFps = numFps >= 48 && h >= 720;
  const fpsSuffix = isHighFps ? `${Math.round(numFps)}` : '';
  const hdrFlag = Boolean(isHdr);

  let baseRes = `${h}p`;
  let badge = null;

  if (h >= 2000) {
    baseRes = '2160p';
    badge = '4K';
  } else if (h >= 1350) {
    baseRes = '1440p';
    badge = '2K';
  } else if (h >= 950) {
    baseRes = '1080p';
    badge = 'FHD';
  } else if (h >= 650) {
    baseRes = '720p';
    badge = 'HD';
  } else if (h >= 440) {
    baseRes = '480p';
  } else if (h >= 320) {
    baseRes = '360p';
  } else if (h >= 200) {
    baseRes = '240p';
  } else if (h > 0) {
    baseRes = '144p';
  }

  const label = `${baseRes}${fpsSuffix}${hdrFlag ? ' HDR' : ''}`;
  const displayBadge = hdrFlag ? (badge || 'HDR') : badge;

  return {
    label,
    badge: displayBadge,
    height: h,
    fps: numFps,
    isHdr: hdrFlag,
    gearBadge: hdrFlag ? 'HDR' : badge,
    fullLabel: displayBadge ? `${label} ${displayBadge}` : label,
  };
}

/**
 * Get gear button badge (HDR, 4K, 2K, FHD, HD) without FPS
 * e.g. '1080p HDR' -> 'HDR', '2160p50' -> '4K', '1440p60' -> '2K', '1080p50' -> 'FHD', '720p60' -> 'HD'
 */
export function getGearBadge(resOrLabel = '', isHdr = false) {
  if (isHdr) return 'HDR';
  if (!resOrLabel) return null;
  const str = String(resOrLabel).toUpperCase();
  if (str.includes('HDR')) return 'HDR';
  if (str.includes('2160') || str.includes('4K')) return '4K';
  if (str.includes('1440') || str.includes('2K')) return '2K';
  if (str.includes('1080') || str.includes('FHD')) return 'FHD';
  if (str.includes('720') || str.includes('HD')) return 'HD';

  const match = str.match(/(\d+)/);
  if (match) {
    const val = parseInt(match[1], 10);
    if (val >= 2000) return '4K';
    if (val >= 1350) return '2K';
    if (val >= 950) return 'FHD';
    if (val >= 650) return 'HD';
  }
  return null;
}

/**
 * Detect codec name from fourCC or codec string
 */
export function detectCodec(fourCC = '', fallback = 'h264') {
  if (!fourCC) return fallback;
  const f = String(fourCC).toLowerCase().trim();

  if (f.includes('av01') || f.includes('av1')) return 'av1';
  if (f.includes('hvc1') || f.includes('hev1') || f.includes('hevc') || f.includes('h265')) return 'hevc';
  if (f.includes('avc1') || f.includes('h264') || f.includes('x264')) return 'h264';
  if (f.includes('vp09') || f.includes('vp9')) return 'vp9';
  if (f.includes('vp08') || f.includes('vp8')) return 'vp8';
  return f;
}

/**
 * Parses time formats into seconds:
 * - Pure seconds: "649", "649s", 649 -> 649
 * - YouTube formats: "10m49s", "1h2m3s", "45s" -> 649
 * - Colon formats: "10:49", "1:10:49" -> 649, 4249
 */
export function parseTimestamp(t) {
  if (!t && t !== 0) return 0;
  if (typeof t === 'number') return Math.max(0, t);
  const str = String(t).trim().toLowerCase();
  if (!str) return 0;

  // Pure digits or number ending in 's' (e.g. "649", "649s")
  if (/^\d+(\.\d+)?s?$/.test(str)) {
    return Math.max(0, parseFloat(str) || 0);
  }

  // Format: 1h2m3s, 10m49s, 45s
  const hourMatch = str.match(/(\d+)h/);
  const minMatch = str.match(/(\d+)m/);
  const secMatch = str.match(/(\d+)s/);
  if (hourMatch || minMatch || secMatch) {
    const h = hourMatch ? parseInt(hourMatch[1], 10) : 0;
    const m = minMatch ? parseInt(minMatch[1], 10) : 0;
    const s = secMatch ? parseInt(secMatch[1], 10) : 0;
    return Math.max(0, h * 3600 + m * 60 + s);
  }

  // Format: "10:49" or "1:10:49"
  if (str.includes(':')) {
    const parts = str.split(':').map(Number);
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      return Math.max(0, parts[0] * 60 + parts[1]);
    }
    if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
      return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    }
  }

  const num = parseFloat(str);
  return isNaN(num) ? 0 : Math.max(0, num);
}

/**
 * Checks if a video belongs to the Music category
 * (Music tracks always restart from 0:00 and do not save progress)
 */
export function isMusicVideo(video) {
  if (!video) return false;
  const cat = String(video.category || '').toLowerCase().trim();
  if (cat === 'music' || cat === 'เพลง') return true;

  const tags = Array.isArray(video.tags)
    ? video.tags.map((t) => String(t).toLowerCase())
    : typeof video.tags === 'string'
      ? video.tags.toLowerCase().split(/[,\s]+/)
      : [];
  if (tags.includes('music') || tags.includes('เพลง')) return true;

  const title = String(video.title || '').toLowerCase();
  if (
    title.includes('official mv') ||
    title.includes('【official mv】') ||
    title.includes('[official mv]') ||
    title.includes('mv') ||
    title.includes('เพลง')
  ) {
    return true;
  }

  return false;
}

// ============================================================================
// 🔒 Video Slug Obfuscation (Reversible 32-bit Feistel Cipher + Base62)
// Format: v_[categoryPrefix][6-char-hash]
// Example: 851 (gaming) -> v_gX22NFW
// ============================================================================
// 62-character alphabet (0-9, a-z, A-Z scrambled)
const B62_ALPHABET = 'kX8mZ3vL9bQ2pW7aN1cF6sY0dG5tH4eJqRiuwzAMBKOSTCUVDEIPojyhlgfnxr';

function roundFunction(val, key) {
  val = Math.imul(val ^ key, 0xcc9e2d51);
  val = (val << 13) | (val >>> 19);
  return Math.imul(val, 0x1b873593) >>> 0;
}

function obfuscateInt(num, key = 0x7b3d9a51) {
  let L = (num >>> 16) & 0xffff;
  let R = num & 0xffff;
  const roundKeys = [0x9e3779b9, 0x6a09e667, 0xbb67ae85, 0x3c6ef372];
  for (let i = 0; i < 4; i++) {
    const temp = R;
    R = (L ^ roundFunction(R, roundKeys[i] ^ key)) & 0xffff;
    L = temp;
  }
  return ((L << 16) | R) >>> 0;
}

function deobfuscateInt(num, key = 0x7b3d9a51) {
  let L = (num >>> 16) & 0xffff;
  let R = num & 0xffff;
  const roundKeys = [0x9e3779b9, 0x6a09e667, 0xbb67ae85, 0x3c6ef372];
  for (let i = 3; i >= 0; i--) {
    const temp = L;
    L = (R ^ roundFunction(L, roundKeys[i] ^ key)) & 0xffff;
    R = temp;
  }
  return ((L << 16) | R) >>> 0;
}

function toBase62(num, length = 6) {
  let res = '';
  let n = num >>> 0;
  for (let i = 0; i < length; i++) {
    res = B62_ALPHABET[n % 62] + res;
    n = Math.floor(n / 62);
  }
  return res;
}

function fromBase62(str) {
  if (!str || typeof str !== 'string') return null;
  let num = 0;
  for (let i = 0; i < str.length; i++) {
    const idx = B62_ALPHABET.indexOf(str[i]);
    if (idx === -1) return null;
    num = num * 62 + idx;
  }
  return num >>> 0;
}

export function getCategoryPrefix(category = '') {
  const cat = String(category || '').toLowerCase().trim();
  if (!cat || cat === 'general' || cat === 'video' || cat === 'undefined' || cat === 'null') return 'v';     // v = video
  if (cat === 'shorts' || cat.startsWith('short')) return 's';      // s = short
  if (cat === 'cinema' || cat.startsWith('cine')) return 'c';       // c = cinema
  if (cat === 'music' || cat === 'เพลง' || cat.startsWith('mus')) return 'm'; // m = music
  if (cat === 'gaming' || cat === 'เกม' || cat.startsWith('game')) return 'g'; // g = gaming
  if (/^[a-z]$/.test(cat[0])) return cat[0];
  return 'v';
}

/**
 * Encodes a numeric video ID into an unguessable slug:
 * Format: v_[categoryPrefix][6-char-hash] (e.g. v_gX22NFW)
 */
export function encodeVideoSlug(id, category = '') {
  if (!id || id === 'undefined' || id === 'null') return '';
  const strId = String(id).trim();
  // If already a valid canonical slug format (e.g. v_ekhuJ3w), return directly
  if (/^v_[a-z0-9][a-zA-Z0-9]{6}$/i.test(strId)) {
    return strId;
  }
  const n = parseInt(strId, 10);
  if (!n || isNaN(n) || n <= 0) return '';
  const prefix = getCategoryPrefix(category);
  const hash = toBase62(obfuscateInt(n), 6);
  return `v_${prefix}${hash}`;
}

/**
 * Decodes a slug or numeric ID back to the integer video ID
 * Supports:
 * - Slugs: 'v_gX22NFW', 'v_mkAf2NA'
 * - Backward compatibility: '851', 851
 * - Raw hash fallback: 'X22NFW'
 * - Resilient cleanup: strips accidental 'undefined' suffix (e.g. 'v_ekhuJ3wundefined' -> 'v_ekhuJ3w')
 */
export function decodeVideoSlug(slugOrId) {
  if (!slugOrId && slugOrId !== 0) return null;
  let str = String(slugOrId).trim();
  if (!str || str === 'undefined' || str === 'null') return null;

  // Auto-clean: restore 'r' if 'undefined' appeared due to previous 61-char alphabet missing index 61
  if (str.includes('undefined')) {
    str = str.replace(/undefined/gi, 'r').trim();
    if (!str || str === 'r') return null;
  }

  if (/^\d+$/.test(str)) {
    const n = parseInt(str, 10);
    return n > 0 ? n : null;
  }
  const match = str.match(/^v_([a-z0-9])([a-zA-Z0-9]{6})$/i);
  if (match) {
    const hashPart = match[2];
    const intVal = fromBase62(hashPart);
    if (intVal === null) return null;
    const decoded = deobfuscateInt(intVal);
    return decoded > 0 ? decoded : null;
  }
  if (/^[a-zA-Z0-9]{6}$/.test(str)) {
    const intVal = fromBase62(str);
    if (intVal !== null) {
      const decoded = deobfuscateInt(intVal);
      return decoded > 0 ? decoded : null;
    }
  }
  return null;
}

export function watchTimeThreshold(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return 15;
  return Math.min(15, Math.max(Math.min(3, duration), duration * 0.3));
}

/**
 * Checks whether a video is classified as 18+, mature, or adult content
 */
export function isMatureVideo(video) {
  if (!video) return false;
  const rating = String(video.content_rating || '').toLowerCase().trim();
  const cat = String(video.category || '').toLowerCase().trim();
  return (
    rating === 'mature' ||
    rating === 'restricted' ||
    rating === 'nsfw' ||
    cat === 'adult' ||
    cat === '18+' ||
    cat === 'mature'
  );
}

export const RESTRICTED_POSTER = '/images/restricted-poster.svg';

export function protectVideoPoster(video) {
  if (!isMatureVideo(video)) return video;
  const { sprite_preview_url, ...safeVideo } = video;
  return { ...safeVideo, thumbnail_url: RESTRICTED_POSTER };
}

const MATURE_POSTER_ROUTE_REGEX = /^\/api\/videos\/(\d+)\/poster(?:\?.*)?$/i;

export function mapSearchSuggestionVideo(v) {
  if (!v) return null;
  const mature = isMatureVideo(v);
  const id = v.id;
  return {
    id,
    title: v.title || '',
    isMature: mature,
    thumbnail: mature
      ? (id ? `/api/videos/${id}/poster` : RESTRICTED_POSTER)
      : (v.thumbnail_url || (id ? `/streams/stream_vid_${id}/poster.jpg` : null)),
  };
}

/**
 * Resolves both the live display thumbnail (respecting current 18+ poster visibility)
 * and the persisted history thumbnail (preserving `/api/videos/:id/poster` instead of
 * baking in `/images/restricted-poster.svg`) for SearchDropdown items.
 */
export function resolveSearchItemThumbnail(item, videos = [], showMaturePosters = false) {
  if (!item) return { displayThumbnail: null, persistedThumbnail: null };

  const allowPosters = Boolean(showMaturePosters);
  const rawThumb =
    typeof item.thumbnail === 'string' && item.thumbnail.trim() ? item.thumbnail.trim() : null;
  const queryLower = String(item.query || '').trim().toLowerCase();

  const safeVideos = Array.isArray(videos) ? videos : [];
  const exactMatch = queryLower
    ? safeVideos.find((v) => v?.title && v.title.trim().toLowerCase() === queryLower)
    : null;
  const partialMatch =
    !exactMatch && queryLower
      ? safeVideos.find(
          (v) =>
            v?.title &&
            (v.title.toLowerCase().includes(queryLower) ||
              queryLower.includes(v.title.toLowerCase()))
        )
      : null;
  const vMatch = exactMatch || partialMatch || null;

  if (item.isMature) {
    const posterRoute =
      (rawThumb && MATURE_POSTER_ROUTE_REGEX.test(rawThumb) && rawThumb) ||
      (item.videoId ? `/api/videos/${item.videoId}/poster` : null) ||
      (vMatch?.id ? `/api/videos/${vMatch.id}/poster` : null);
    return {
      displayThumbnail: allowPosters && posterRoute ? posterRoute : RESTRICTED_POSTER,
      persistedThumbnail: posterRoute || null,
    };
  }

  if (rawThumb && MATURE_POSTER_ROUTE_REGEX.test(rawThumb)) {
    return {
      displayThumbnail: allowPosters ? rawThumb : RESTRICTED_POSTER,
      persistedThumbnail: rawThumb,
    };
  }

  if (!rawThumb || rawThumb === RESTRICTED_POSTER) {
    if (vMatch) {
      if (vMatch.isMature) {
        const posterRoute = vMatch.id ? `/api/videos/${vMatch.id}/poster` : null;
        return {
          displayThumbnail: allowPosters && posterRoute ? posterRoute : RESTRICTED_POSTER,
          persistedThumbnail: posterRoute || null,
        };
      }
      return {
        displayThumbnail: vMatch.thumbnail || rawThumb,
        persistedThumbnail: vMatch.thumbnail || null,
      };
    }
    return {
      displayThumbnail: rawThumb,
      persistedThumbnail: rawThumb === RESTRICTED_POSTER ? null : rawThumb,
    };
  }

  if (exactMatch?.isMature) {
    const posterRoute = exactMatch.id ? `/api/videos/${exactMatch.id}/poster` : null;
    return {
      displayThumbnail: allowPosters && posterRoute ? posterRoute : RESTRICTED_POSTER,
      persistedThumbnail: posterRoute || null,
    };
  }

  return {
    displayThumbnail: rawThumb,
    persistedThumbnail: rawThumb,
  };
}

export function isPreviewImage(name) {
  return /\.(?:jpe?g|png|webp|gif|avif|svg|bmp|ico|heic|heif)$/i.test(name || '');
}

export function encodeUploadId(id) {
  return encodeVideoSlug(id, 'upload').replace(/^v_/, 'u_');
}

export function decodeUploadId(value) {
  if (typeof value !== 'string') return null;
  const legacy = /^u_([1-9]\d*)$/.exec(value);
  const id = legacy ? Number(legacy[1]) : /^u_u[a-zA-Z0-9]{6}$/.test(value)
    ? decodeVideoSlug(value.replace(/^u_/, 'v_'))
    : null;
  if (!id || id > 2147483647) return null;
  return legacy || encodeUploadId(id) === value ? id : null;
}

export function getVideoResumeTime(position, duration) {
  const saved = Number(position);
  const length = Number(duration);
  if (!Number.isFinite(saved) || saved <= 5) return 0;

  // Playback considers the final half-second ended, and history stores whole seconds.
  if (Number.isFinite(length) && length > 0 && length - saved <= 1.5) return 0;

  return saved;
}
