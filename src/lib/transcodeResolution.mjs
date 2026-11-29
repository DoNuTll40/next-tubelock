const RENDITION_WIDTHS = {
  144: 256,
  360: 640,
  480: 854,
  720: 1280,
  1080: 1920,
  1440: 2560,
  2160: 3840,
};

function getLandscapeDimensions(width, height) {
  return width > 0 && width < height ? [height, width] : [width, height];
}

export function getSourceResolutionLabel(width, height) {
  const [longEdge, shortEdge] = getLandscapeDimensions(width, height);
  if (shortEdge >= 2160 || longEdge >= RENDITION_WIDTHS[2160]) return '4K';
  if (shortEdge >= 1440 || longEdge >= RENDITION_WIDTHS[1440]) return '2K';
  if (shortEdge >= 1080 || longEdge >= RENDITION_WIDTHS[1080]) return '1080p';
  if (shortEdge >= 720 || longEdge >= RENDITION_WIDTHS[720]) return '720p';
  if (shortEdge >= 480 || longEdge >= RENDITION_WIDTHS[480]) return '480p';
  return '360p';
}

export function supportsRendition(width, height, tier) {
  const [longEdge, shortEdge] = getLandscapeDimensions(width, height);
  return shortEdge >= tier || (tier >= 1440 && longEdge >= RENDITION_WIDTHS[tier]);
}

export function getRenditionDimensions(width, height, tier) {
  const [longEdge, shortEdge] = getLandscapeDimensions(width, height);
  const scale = Math.min(1, RENDITION_WIDTHS[tier] / longEdge, tier / shortEdge);
  return {
    width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2),
  };
}
