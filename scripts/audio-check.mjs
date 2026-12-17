import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// A declared track (even with a duration) can contain zero readable packets.
// Decode just the first audio frame. Digital silence is valid PCM too.
export async function assertAudioSamples(inputPath, label) {
  const context = `Audio check failed [${label}]`;
  if (!inputPath || /^(?:[a-z][a-z\d+.-]*:\/\/|[\\/]{2})/i.test(inputPath)) {
    throw Error(`${context}: expected a local media file`);
  }
  let result;
  try {
    result = await run('ffmpeg', [
      '-nostdin', '-hide_banner', '-v', 'error', '-protocol_whitelist', 'file',
      '-max_alloc', '268435456', '-probesize', '4194304', '-analyzeduration', '5000000',
      '-threads', '1', '-t', '10', '-i', path.resolve(inputPath),
      '-map', '0:a:0', '-frames:a', '1', '-af', 'atrim=end_sample=1024',
      '-ac', '1', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1',
    ], {
      encoding: 'buffer', timeout: 30000, killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024, windowsHide: true,
    });
  } catch (error) {
    const reason = error.killed ? 'decoder stopped or timed out' : `FFmpeg exit ${error.code}`;
    throw Error(`${context}: ${reason}`);
  }
  if (result.stdout.length < 2) throw Error(`${context}: no decodable audio samples`);
}
