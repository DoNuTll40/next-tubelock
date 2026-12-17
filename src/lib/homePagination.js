import { formatResolutionBadge } from './videoUtils.js';

export const FIRST_BATCH = 18;
export const NEXT_BATCH = 12;

export function parseHomeIds(value) {
  if (!value || value.length > NEXT_BATCH * 11) return null;
  const ids = value.split(',');
  if (ids.length > NEXT_BATCH || ids.some(id => !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647)) return null;
  return [...new Set(ids.map(Number))];
}

// Apply the chip to the entire eligible pool before slicing the first page.
export function matchesHomeCategory(v, activeCategory) {
  if (activeCategory === 'all') return true;
  const res = formatResolutionBadge(v.resolution);
  const codec = (v.codec || '').toLowerCase();
  const vCat = (v.category || '').toLowerCase();
  const vTags = Array.isArray(v.tags) ? v.tags.map((t) => String(t).toLowerCase()) : [];
  const titleLower = (v.title || '').toLowerCase();

  // Content categories
  if (activeCategory === 'shorts') {
    return vCat === 'shorts' || vTags.includes('shorts') || (v.resolution && v.resolution.includes('Vertical')) || titleLower.includes('#shorts');
  }
  if (activeCategory === 'music') {
    return vCat === 'music' || vTags.includes('music') || vTags.includes('เพลง') || titleLower.includes('mv') || titleLower.includes('เพลง') || titleLower.includes('official');
  }
  if (activeCategory === 'entertainment') {
    return vCat === 'entertainment' || vTags.includes('entertainment') || vTags.includes('บันเทิง');
  }
  if (activeCategory === 'gaming') {
    return vCat === 'gaming' || vTags.includes('gaming') || vTags.includes('เกม');
  }
  if (activeCategory === 'tech') {
    return vCat === 'tech' || vTags.includes('tech') || vTags.includes('ไอที') || vTags.includes('code');
  }
  if (activeCategory === 'education') {
    return vCat === 'education' || vTags.includes('education') || vTags.includes('การศึกษา');
  }

  // Technical categories
  if (activeCategory === 'hls') return v.source_type === 'hls';
  if (activeCategory === 'direct') return v.source_type === 'file';
  if (activeCategory === '4k') return res === '4K';
  if (activeCategory === '2k') return res === '2K';
  if (activeCategory === '1080p') return res === '1080p';
  if (activeCategory === '720p') return res === '720p';
  if (activeCategory === 'av1') return codec.includes('av1') || codec.includes('av01');
  if (activeCategory === 'hevc') return codec.includes('hevc') || codec.includes('h265') || codec.includes('hvc1');
  if (activeCategory === 'h264') return codec.includes('h264') || codec.includes('avc1');
  if (activeCategory === 'large') return Number(v.file_size_bytes || 0) > 100 * 1024 * 1024;
  return true;
}

export function homePage(rows, category) {
  const matches = rows.filter(row => matchesHomeCategory(row, category));
  return {
    videos: matches.slice(0, FIRST_BATCH),
    remainingIds: matches.slice(FIRST_BATCH).map(row => row.id),
  };
}
