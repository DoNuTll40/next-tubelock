import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { createHlsFolder, uploadHlsFileDirect, createHlsFileUploadSession } from './onedriveServer';
import { getDb } from './db';
import { getSourceTier, getRenditionDimensions, tierLabel } from './transcodeResolution.mjs';

const execFileAsync = promisify(execFile);

/**
 * Run ffprobe to get comprehensive video metadata
 */
export async function probeVideoNative(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', '-i', filePath,
    ], { maxBuffer: 10 * 1024 * 1024 });
    const data = JSON.parse(stdout);

    const videoStream = data.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) || {};
    const audioStream = data.streams?.find((s) => s.codec_type === 'audio');

    const matrix = videoStream.side_data_list?.find(entry => entry.side_data_type === 'Display Matrix');
    const rotation = Number(matrix?.rotation ?? videoStream.tags?.rotate) || 0;
    const rotated = Math.abs(rotation % 180) === 90;
    const width = Number(rotated ? videoStream.height : videoStream.width);
    const height = Number(rotated ? videoStream.width : videoStream.height);
    const tier = Math.min(1080, getSourceTier(width, height));
    if (!tier) throw Error('Missing video dimensions');
    const output = getRenditionDimensions(width, height, tier);
    const codec = (videoStream.codec_name || 'h264').toLowerCase();
    const duration = parseFloat(data.format?.duration || videoStream.duration || 0);

    // Calculate FPS
    let fps = 30;
    if (videoStream.r_frame_rate) {
      const parts = videoStream.r_frame_rate.split('/');
      if (parts.length === 2 && parseFloat(parts[1]) > 0) {
        fps = Math.round(parseFloat(parts[0]) / parseFloat(parts[1]));
      }
    }

    const resolution = tierLabel(tier);

    return {
      width,
      height,
      output: { ...output, tier },
      canCopy: !rotation && output.width === width && output.height === height && ['h264', 'avc1'].includes(codec),
      duration: Math.round(duration),
      fps,
      codec,
      hasAudio: !!audioStream,
      resolution,
      sizeBytes: parseInt(data.format?.size || 0, 10),
    };
  } catch (err) {
    console.warn('[probeVideoNative error]:', err.message);
    throw err;
  }
}

/**
 * Capture high quality thumbnail image from video frame using FFmpeg
 */
export async function extractThumbnailNative(filePath, outputPath, timeOffsetSec = 1) {
  try {
    await execFileAsync('ffmpeg', [
      '-ss', String(timeOffsetSec), '-i', filePath, '-frames:v', '1',
      '-vf', 'scale=640:-2', '-q:v', '2', outputPath, '-y',
    ]);
    return true;
  } catch (err) {
    console.warn('[extractThumbnailNative error]:', err.message);
    return false;
  }
}

/**
 * Slice video into HLS segments using native FFmpeg with multi-threading and hardware acceleration
 */
export function sliceVideoToHlsNative(inputPath, outputDir, options = {}) {
  const {
    meta,
    duration = 0,
    onProgress = () => {},
  } = options;

  return new Promise((resolve, reject) => {
    fs.mkdirSync(outputDir, { recursive: true });

    const playlistPath = path.join(outputDir, 'playlist.m3u8');
    const segmentPattern = path.join(outputDir, 'segment_%03d.ts');

    let args = [];

    if (meta.canCopy) {
      // Direct Stream Copy: Ultra-fast (takes 2-5 seconds, virtually zero CPU)
      args = [
        '-i', inputPath, '-map', '0:V:0', '-map', '0:a:0?',
        '-c', 'copy',
        '-f', 'hls',
        '-hls_time', '6',
        '-hls_list_size', '0',
        '-hls_segment_type', 'mpegts',
        '-hls_flags', 'split_by_time',
        '-hls_segment_filename', segmentPattern,
        playlistPath,
        '-y',
      ];
    } else {
      const scaleArgs = meta.width === meta.output.width && meta.height === meta.output.height
        ? [] : ['-vf', 'scale=' + meta.output.width + ':' + meta.output.height];
      args = [
        '-i', inputPath, '-map', '0:V:0', '-map', '0:a:0?',
        ...scaleArgs,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '22',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-f', 'hls',
        '-hls_time', '6',
        '-hls_list_size', '0',
        '-hls_segment_type', 'mpegts',
        '-hls_flags', 'split_by_time',
        '-hls_segment_filename', segmentPattern,
        playlistPath,
        '-y',
      ];
    }

    const ffmpegProc = spawn('ffmpeg', args);

    ffmpegProc.stderr.on('data', (chunk) => {
      const line = chunk.toString();
      const timeMatch = line.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (timeMatch && duration > 0) {
        const hours = parseFloat(timeMatch[1]);
        const mins = parseFloat(timeMatch[2]);
        const secs = parseFloat(timeMatch[3]);
        const currentSecs = hours * 3600 + mins * 60 + secs;
        const pct = Math.min(99, Math.round((currentSecs / duration) * 100));
        onProgress(pct);
      }
    });

    ffmpegProc.on('close', (code) => {
      if (code === 0) {
        onProgress(100);
        resolve(true);
      } else {
        reject(new Error(`FFmpeg exited with code ${code}`));
      }
    });

    ffmpegProc.on('error', (err) => {
      reject(err);
    });
  });
}

/**
 * Write master.m3u8 playlist file
 */
export function writeMasterPlaylist(outputDir, meta) {
  const masterPath = path.join(outputDir, 'master.m3u8');
  const { width: targetW, height: targetH, tier } = meta.output;
  const bandwidth = tier >= 1080 ? 6000000 : 3000000;
  const content = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${targetW}x${targetH},X-TUBELOCK-QUALITY=${tier}\nplaylist.m3u8\n`;
  fs.writeFileSync(masterPath, content, 'utf8');
}

/**
 * Upload all files in an HLS output directory to OneDrive
 */
export async function uploadHlsFolderToOneDrive(outputDir, parentFolder, subFolderName, onProgress = () => {}) {
  const folderInfo = await createHlsFolder(parentFolder, subFolderName);
  const folderId = folderInfo.folderId;

  const files = fs.readdirSync(outputDir);
  const hlsFiles = files.filter((f) => f.endsWith('.m3u8') || f.endsWith('.ts') || f.endsWith('.jpg'));

  let uploadedCount = 0;
  let thumbUrl = '';

  for (let i = 0; i < hlsFiles.length; i++) {
    const fileName = hlsFiles[i];
    const filePath = path.join(outputDir, fileName);
    const fileBuffer = fs.readFileSync(filePath);

    onProgress({
      currentFile: i + 1,
      totalFiles: hlsFiles.length,
      fileName,
      percent: Math.round(((i + 1) / hlsFiles.length) * 100),
    });

    if (fileBuffer.length < 4 * 1024 * 1024) {
      let attempts = 0;
      let res = null;
      while (!res && attempts < 3) {
        attempts++;
        try {
          res = await uploadHlsFileDirect(folderId, fileName, fileBuffer);
          if (fileName.endsWith('.jpg')) {
            thumbUrl = res['@microsoft.graph.downloadUrl'] || '';
          }
        } catch (err) {
          if (attempts >= 3) throw err;
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    } else {
      // Chunked upload for files >= 4MB
      const sessionData = await createHlsFileUploadSession(folderId, fileName);
      const uploadUrl = sessionData.uploadUrl;
      const CHUNK_SIZE = 320 * 1024 * 10;
      let start = 0;

      while (start < fileBuffer.length) {
        const end = Math.min(start + CHUNK_SIZE, fileBuffer.length);
        const chunk = fileBuffer.subarray(start, end);
        const contentRange = `bytes ${start}-${end - 1}/${fileBuffer.length}`;

        let attempts = 0;
        let success = false;
        while (!success && attempts < 3) {
          attempts++;
          try {
            const putRes = await fetch(uploadUrl, {
              method: 'PUT',
              headers: {
                'Content-Range': contentRange,
                'Content-Length': chunk.length.toString(),
                'Content-Type': 'application/octet-stream',
              },
              body: chunk,
            });
            if (putRes.ok || putRes.status === 202) {
              success = true;
            } else {
              const errText = await putRes.text();
              throw new Error(`HTTP ${putRes.status}: ${errText}`);
            }
          } catch (err) {
            if (attempts >= 3) throw err;
            await new Promise((r) => setTimeout(r, 1000));
          }
        }

        start = end;
      }
    }

    uploadedCount++;
  }

  return {
    folderId,
    folderName: folderInfo.folderName,
    filesCount: uploadedCount,
    thumbUrl,
  };
}
