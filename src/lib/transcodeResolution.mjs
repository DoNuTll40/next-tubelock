const RENDITION_WIDTHS = {
  144: 256,
  240: 426,
  360: 640,
  480: 854,
  720: 1280,
  1080: 1920,
  1440: 2560,
  2160: 3840,
};

const PORTRAIT_CROP_TIERS = [2160, 1440, 1080, 720, 480, 360, 240];

function getLandscapeDimensions(width, height) {
  if (!(width > 0 && width < height)) return [width, height];

  // Cropped vertical clips keep a landscape tier height and lose width (e.g. 606x1080).
  // Rank those by height, like a 16:9 clip of the same height, so they still get 720p/1080p.
  // Standard 9:16 portraits (1080x1920, 720x1280) stay taller than that band and are rotated.
  for (let i = 0; i < PORTRAIT_CROP_TIERS.length; i++) {
    const tier = PORTRAIT_CROP_TIERS[i];
    const lowerTier = PORTRAIT_CROP_TIERS[i + 1] ?? 144;
    const standardLowerPortraitHeight = RENDITION_WIDTHS[lowerTier];
    if (height >= tier && height < standardLowerPortraitHeight && width < tier) {
      return [Math.round(height * 16 / 9), height];
    }
  }

  return [height, width];
}

export function getSourceResolutionLabel(width, height) {
  const [longEdge, shortEdge] = getLandscapeDimensions(width, height);
  if (shortEdge >= 2160 || longEdge >= RENDITION_WIDTHS[2160]) return '4K';
  if (shortEdge >= 1440 || longEdge >= RENDITION_WIDTHS[1440]) return '2K';
  if (shortEdge >= 1080 || longEdge >= RENDITION_WIDTHS[1080]) return '1080p';
  if (shortEdge >= 720 || longEdge >= RENDITION_WIDTHS[720]) return '720p';
  if (shortEdge >= 480 || longEdge >= RENDITION_WIDTHS[480]) return '480p';
  if (supportsRendition(width, height, 360)) return '360p';
  if (supportsRendition(width, height, 240)) return '240p';
  return '144p';
}

export function supportsRendition(width, height, tier) {
  const [longEdge, shortEdge] = getLandscapeDimensions(width, height);
  // Cropped SD content can qualify by width while retaining its original aspect ratio.
  if (tier === 360 && shortEdge >= 240 && longEdge >= RENDITION_WIDTHS[360]) return true;
  if (tier === 240 && shortEdge >= 144 && longEdge >= RENDITION_WIDTHS[240]) return true;
  return shortEdge >= tier || (tier >= 1440 && longEdge >= RENDITION_WIDTHS[tier]);
}

export function getRenditionDimensions(width, height, tier) {
  const [longEdge, shortEdge] = getLandscapeDimensions(width, height);
  // The highest available label represents the source, even between standard sizes.
  const scale = tier === getActiveRenditionTiers(width, height).at(-1)
    ? 1
    : Math.min(1, RENDITION_WIDTHS[tier] / longEdge, tier / shortEdge);
  return {
    width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2),
  };
}

export const STANDARD_RENDITION_SPECS = Object.freeze({
  144: Object.freeze({ bitrateK: 200, maxrateK: 250, bufsizeK: 400, level: '2.1' }),
  240: Object.freeze({ bitrateK: 350, maxrateK: 420, bufsizeK: 700, level: '3.0' }),
  360: Object.freeze({ bitrateK: 600, maxrateK: 700, bufsizeK: 1200, level: '3.0' }),
  480: Object.freeze({ bitrateK: 1000, maxrateK: 1200, bufsizeK: 2000, level: '3.0' }),
  720: Object.freeze({ bitrateK: 3500, maxrateK: 4500, bufsizeK: 6000, level: '3.1' }),
  1080: Object.freeze({ bitrateK: 8500, maxrateK: 11000, bufsizeK: 16000, level: '4.2' }),
  1440: Object.freeze({ bitrateK: 12000, maxrateK: 16000, bufsizeK: 24000, level: '5.1' }),
  2160: Object.freeze({ bitrateK: 20000, maxrateK: 24000, bufsizeK: 36000, level: '5.2' }),
});

const H264_HIGH_LEVEL_CAPS_K = [
  { level: '2.1', maxVbvK: 5000 },
  { level: '3.0', maxVbvK: 12500 },
  { level: '3.1', maxVbvK: 17500 },
  { level: '4.0', maxVbvK: 25000 },
  { level: '4.2', maxVbvK: 62500 },
  { level: '5.1', maxVbvK: 300000 },
  { level: '5.2', maxVbvK: Infinity },
];

function resolveH264HighProfileLevel(baseLevel, maxrateK, bufsizeK) {
  const startIdx = Math.max(
    0,
    H264_HIGH_LEVEL_CAPS_K.findIndex((entry) => entry.level === baseLevel)
  );
  const peakVbvK = Math.max(Number(maxrateK) || 0, Number(bufsizeK) || 0);
  for (let i = startIdx; i < H264_HIGH_LEVEL_CAPS_K.length; i++) {
    if (peakVbvK <= H264_HIGH_LEVEL_CAPS_K[i].maxVbvK) {
      return H264_HIGH_LEVEL_CAPS_K[i].level;
    }
  }
  return '5.2';
}

/**
 * Returns true when the source clip is 720p or lower (i.e. below 1080p Full HD).
 */
export function isAtMost720pSource(width, height) {
  const label = getSourceResolutionLabel(width, height);
  return !['1080p', '2K', '4K'].includes(label) && !supportsRendition(width, height, 1080);
}

/**
 * Returns true when the source clip is 480p or lower (i.e. below 720p HD).
 */
export function isAtMost480pSource(width, height) {
  const label = getSourceResolutionLabel(width, height);
  return !['720p', '1080p', '2K', '4K'].includes(label) && !supportsRendition(width, height, 720);
}

const MAX_SHARPNESS_X264_PARAMS = 'aq-mode=3:psy-rd=1.1,0.15';
const MAX_SHARPNESS_CRF = 17;
const MAX_SHARPNESS_MIN_MAXRATE_K = Object.freeze({
  144: 800,
  240: 1500,
  360: 2500,
  480: 3500,
});

/**
 * Returns the x264 preset, rate-control mode, and tuning parameters for SD renditions (`144p`–`480p`):
 * - Source <= 480p: uses CRF-capped VBR (`-crf 17` + `veryslow` + `aq-mode=3:psy-rd=1.1,0.15`,
 *   keeping default H.264 deblock `0,0` and no sharpening filter so fast-motion scenes never
 *   macroblock or turn pixelated). Pass 1 `144p` stays `ultrafast` ABR for instant READY unlock
 *   unless `144p` is the clip's only rendition.
 * - Source >= 720p: keeps existing `ultrafast` (144p) and `veryfast` (240p–480p) ABR with no extra params.
 */
export function getSdEncodeProfile(width, height, { isPass1 = false } = {}) {
  const maxSharpnessSd = width > 0 && height > 0 && isAtMost480pSource(width, height);
  if (isPass1) {
    const is144Only = maxSharpnessSd && getSdRenditionTiers(width, height).length === 0;
    return is144Only
      ? {
          preset: 'veryslow',
          crf: MAX_SHARPNESS_CRF,
          x264Params: MAX_SHARPNESS_X264_PARAMS,
          sharpenFilter: null,
          isMaxSharpness: true,
        }
      : { preset: 'ultrafast', crf: null, x264Params: null, sharpenFilter: null, isMaxSharpness: false };
  }
  return maxSharpnessSd
    ? {
        preset: 'veryslow',
        crf: MAX_SHARPNESS_CRF,
        x264Params: MAX_SHARPNESS_X264_PARAMS,
        sharpenFilter: null,
        isMaxSharpness: true,
      }
    : { preset: 'veryfast', crf: null, x264Params: null, sharpenFilter: null, isMaxSharpness: false };
}

/**
 * Returns the SD rendition tiers (excluding 144p, which is always unlocked first in Pass 1)
 * that Lane 1 (`fast_sd`) should produce:
 * - Source <= 720p: includes 240p alongside 360p and 480p whenever supported by source dimensions.
 * - Source >= 1080p: keeps standard [360, 480].
 */
export function getSdRenditionTiers(width, height) {
  const candidates = isAtMost720pSource(width, height) ? [240, 360, 480] : [360, 480];
  return candidates.filter((tier) => supportsRendition(width, height, tier));
}

export function getActiveRenditionTiers(width, height) {
  const candidates = isAtMost720pSource(width, height)
    ? [144, 240, 360, 480, 720]
    : [144, 360, 480, 720, 1080, 1440, 2160];
  return candidates.filter((tier) => tier === 144 || supportsRendition(width, height, tier));
}

const HD_ENCODE_CAP_K = 5000;

/**
 * Computes the video bitrate plan (`bitrateK`, `maxrateK`, `bufsizeK`, `manifestBitrate`, `level`)
 * for a given tier:
 * - For sources <= 720p, scale SD tiers from twice the original video bitrate.
 *   Cap only the 720p encode target and VBV maxrate at 5 Mbps. Copy bypasses encoding.
 * - For sources >= 1080p (or when source bitrate cannot be read by ffprobe): uses standard bitrates.
 */
export function getRenditionBitratePlan(
  { width = 0, height = 0, sourceVideoBitrateBps = 0 } = {},
  tier
) {
  const base = STANDARD_RENDITION_SPECS[tier] || STANDARD_RENDITION_SPECS[360];
  const rawSourceBps = Number(sourceVideoBitrateBps) || 0;
  const useDoubledSourceRule =
    width > 0 &&
    height > 0 &&
    isAtMost720pSource(width, height) &&
    rawSourceBps > 0;

  const isCrfSdHeadroom =
    width > 0 &&
    height > 0 &&
    isAtMost480pSource(width, height) &&
    tier in MAX_SHARPNESS_MIN_MAXRATE_K;

  if (!useDoubledSourceRule) {
    const maxrateK = isCrfSdHeadroom
      ? Math.max(base.maxrateK, base.bitrateK * 2, MAX_SHARPNESS_MIN_MAXRATE_K[tier])
      : base.maxrateK;
    const bufsizeK = isCrfSdHeadroom
      ? Math.max(base.bufsizeK, maxrateK * 2)
      : base.bufsizeK;
    const level = isCrfSdHeadroom
      ? resolveH264HighProfileLevel(base.level, maxrateK, bufsizeK)
      : base.level;
    return {
      tier,
      bitrateK: base.bitrateK,
      maxrateK,
      bufsizeK,
      manifestBitrate: base.bitrateK * 1000,
      level,
      scaledFromSource: false,
    };
  }

  const activeTiers = getActiveRenditionTiers(width, height);
  const topTier = activeTiers[activeTiers.length - 1] || 144;
  const topBase = STANDARD_RENDITION_SPECS[topTier] || base;
  const doubledK = Math.max(64, Math.round((rawSourceBps * 2) / 1000));
  const topTargetK = topTier === 720 ? Math.min(doubledK, HD_ENCODE_CAP_K) : doubledK;
  const scaleFactor = doubledK / topBase.bitrateK;

  let prevBitrateK = 0;
  const tierBitrateMap = new Map();
  for (const t of activeTiers) {
    const tBase = STANDARD_RENDITION_SPECS[t] || base;
    const rawTierK = Math.round(tBase.bitrateK * scaleFactor);
    const safeTierK = t === 720 ? topTargetK : Math.max(32, prevBitrateK + 1, rawTierK);
    tierBitrateMap.set(t, safeTierK);
    prevBitrateK = safeTierK;
  }

  const bitrateK =
    tierBitrateMap.get(tier) ?? Math.max(32, Math.round(base.bitrateK * scaleFactor));
  const maxrateRatio = base.maxrateK / base.bitrateK;
  const bufsizeRatio = base.bufsizeK / base.bitrateK;
  const baseMaxrateK = Math.max(bitrateK, Math.round(bitrateK * maxrateRatio));
  const maxrateK = isCrfSdHeadroom
    ? Math.max(baseMaxrateK, bitrateK * 2, MAX_SHARPNESS_MIN_MAXRATE_K[tier])
    : topTier === 720 && tier === 720 ? Math.min(baseMaxrateK, HD_ENCODE_CAP_K) : baseMaxrateK;
  const bufsizeK = isCrfSdHeadroom
    ? Math.max(maxrateK * 2, Math.round(bitrateK * bufsizeRatio))
    : Math.max(maxrateK, Math.round(bitrateK * bufsizeRatio));
  const level = resolveH264HighProfileLevel(base.level, maxrateK, bufsizeK);

  return {
    tier,
    bitrateK,
    maxrateK,
    bufsizeK,
    manifestBitrate: bitrateK * 1000,
    level,
    scaledFromSource: true,
    topTier,
    topTargetK,
  };
}
