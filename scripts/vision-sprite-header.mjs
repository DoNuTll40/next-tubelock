import { copyFile } from 'node:fs/promises';
import sharp from 'sharp';
import { formatDurationShort } from './worker-utils.js';

const HEADER_HEIGHT_TAG = 'TubeLock:VisionSpriteHeaderHeight=';
const UNKNOWN = 'Unknown';
const XML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

function cleanText(value) {
  return String(value ?? '').toWellFormed().replace(/[\p{Cc}\s]+/gu, ' ').trim();
}

function formatFileSize(sizeBytes) {
  let size = Number(sizeBytes);
  if (!Number.isFinite(size) || size <= 0) return UNKNOWN;

  const units = ['B', 'KB', 'MB', 'GB'];
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${Number(size.toFixed(unit ? 1 : 0))} ${units[unit]}`;
}

export async function renderVisionSpriteHeader({ framesPath, gridPath, previewPath, title, resolution, fps, sizeBytes, duration }) {
  const { width, height } = await sharp(framesPath).metadata();
  const inset = Math.round(width * 0.02);
  const fontSize = Math.max(10, Math.round(width * 0.017));
  const rowGap = Math.round(fontSize * 0.36);
  const frameRate = Number(fps);
  const seconds = Number(duration);
  const resolutionText = cleanText(resolution) || UNKNOWN;
  const fpsText = Number.isFinite(frameRate) && frameRate > 0 ? ` ${Number(frameRate.toFixed(3))} fps` : '';
  const captions = [
    `Video Name: ${cleanText(title) || UNKNOWN}`,
    `Video Resolution: ${resolutionText}${fpsText}`,
    `Video Size: ${formatFileSize(sizeBytes)}`,
    `Video Duration: ${Number.isFinite(seconds) && seconds > 0 ? formatDurationShort(seconds) : UNKNOWN}`,
  ];

  const rows = await Promise.all(captions.map((caption) => sharp({
    text: {
      text: `<span foreground="#ffffff">${caption.replace(/[&<>]/g, (char) => XML_ENTITIES[char])}</span>`,
      font: `sans-serif bold ${fontSize}`,
      width: width - 2 * inset,
      spacing: rowGap,
      wrap: 'word-char',
      rgba: true,
    },
  }).png().toBuffer({ resolveWithObject: true })));

  let top = inset;
  const layers = rows.map(({ data, info }) => {
    const layer = { input: data, top, left: inset };
    top += info.height + rowGap;
    return layer;
  });
  const headerHeight = top + inset - rowGap;
  layers.push({ input: framesPath, top: headerHeight, left: 0 });

  await sharp({ create: { width, height: height + headerHeight, channels: 3, background: '#000000' } })
    .composite(layers)
    .withExif({ IFD0: { ImageDescription: `${HEADER_HEIGHT_TAG}${headerHeight}` } })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    .toFile(gridPath);

  await sharp(gridPath)
    .resize({ width: 960, withoutEnlargement: true })
    .jpeg({ quality: 86, chromaSubsampling: '4:4:4' })
    .toFile(previewPath);
}

export async function restoreVisionSpriteFrames(gridPath, framesPath) {
  const image = sharp(gridPath);
  const { width, height, exif } = await image.metadata();
  const match = exif?.toString('latin1').match(new RegExp(`${HEADER_HEIGHT_TAG}(\\d+)`));
  const headerHeight = Number(match?.[1]);
  if (!(headerHeight > 0 && headerHeight < height)) {
    await copyFile(gridPath, framesPath);
    return;
  }

  await image.extract({ left: 0, top: headerHeight, width, height: height - headerHeight })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
    .toFile(framesPath);
}
