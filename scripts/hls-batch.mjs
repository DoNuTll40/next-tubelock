import fs from 'node:fs';
import path from 'node:path';
import { parseHlsShardManifest } from '../src/lib/uhdShards.mjs';

// Check the encoder's local files while they still exist. Upload removes
// successful segments, so a missing file must stop the batch before any PUT.
export function checkHlsBatch(dir, files) {
  const names = new Set(files);
  function requireFile(name) {
    if (!names.has(name) || path.basename(name) !== name) throw Error('Missing HLS asset: ' + name);
    const stat = fs.statSync(path.join(dir, name));
    if (!stat.isFile() || !stat.size) throw Error('Empty HLS asset: ' + name);
  }
  for (const name of files) {
    const slice = /^shard_(\d+p(?:_hdr)?)_s(\d+)\.json$/.exec(name);
    const direct = /^(\d+p(?:_hdr)?)\.m3u8$/.exec(name);
    if (!slice && !direct) continue;
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    const data = slice ? JSON.parse(text) : parseHlsShardManifest(text, {
      qualityName: direct[1], shardIndex: 0, shardCount: 1,
    });
    const label = slice ? slice[1] + '_s' + slice[2] : direct[1];
    if (data.isFmp4) {
      if (data.initFile !== 'init_' + label + '.mp4') throw Error('Unexpected HLS init file');
      requireFile(data.initFile);
    }
    if (!data.segments?.length) throw Error('Empty HLS playlist');
    for (const [index, segment] of data.segments.entries()) {
      const expected = 'stream_' + label + '_' + String(index).padStart(3, '0') + (data.isFmp4 ? '.m4s' : '.ts');
      if (segment.uri !== expected) throw Error('Expected HLS asset: ' + expected);
      requireFile(expected);
    }
  }
}
